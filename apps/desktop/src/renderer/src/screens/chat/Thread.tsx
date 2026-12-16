import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { ArrowUp, AtSign, Paperclip, Square } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Select } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { AttachmentChip, type ChatData, MessageRow, StatusLine } from './parts';

export type Scope = 'new' | 'all' | `app:${string}`;
export interface PageCtx {
  route?: string;
  appId?: string | null;
  sessionId?: string | null;
  step?: string | null;
  doc?: string | null;
}

/** Live chat data: refetched whenever the chat changes in the main process. */
export function useChat(chatId: string | null) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const q = useQuery({ ...trpc.chat.get.queryOptions({ id: chatId ?? '' }), enabled: !!chatId });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useSubscription(
    trpc.chat.onChange.subscriptionOptions(undefined, {
      onData: (id) => {
        if (timer.current) return;
        timer.current = setTimeout(() => {
          timer.current = null;
          void qc.invalidateQueries({ queryKey: trpc.chat.list.queryKey() });
          if (id === chatId) void qc.invalidateQueries({ queryKey: trpc.chat.get.queryKey({ id }) });
        }, 120);
      },
    }),
  );
  return q;
}

const PLACEHOLDER: Record<string, string> = {
  new: 'Ask Rivet, or drop more docs, screenshots or links…',
  all: 'Ask about or change any app, or all of them…',
  app: 'Ask about this app, or change something in it…',
};

function Mention({ onPick, appId }: { onPick: (s: string) => void; appId: string | null }) {
  const trpc = useTRPC();
  const [q, setQ] = useState('');
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: docs = [] } = useQuery({ ...trpc.apps.docs.queryOptions({ id: appId ?? '' }), enabled: !!appId });
  const items = [
    ...apps.map((a) => ({ k: `app-${a.id}`, label: a.name, kind: 'app', insert: `@${a.name.replace(/\s+/g, '')}` })),
    ...roles.map((r) => ({ k: `role-${r.role}`, label: r.label, kind: 'role', insert: `@${r.role}` })),
    ...docs.map((d) => ({ k: `doc-${d.abs}`, label: d.path, kind: 'doc', insert: `@${d.root}/${d.path}` })),
  ].filter(
    (i) => !q || i.label.toLowerCase().includes(q.toLowerCase()) || i.insert.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <div className="absolute bottom-12 left-0 z-30 flex w-72 flex-col overflow-hidden rounded-xl border border-border-strong bg-surface shadow-pop">
      <input
        // biome-ignore lint/a11y/noAutofocus: the mention list opens to be typed into
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Mention an app, role or doc"
        className="h-9 border-b border-border bg-transparent px-3 text-sm outline-none placeholder:text-ink-3"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && items[0]) onPick(items[0].insert);
          if (e.key === 'Escape') onPick('');
        }}
      />
      <div className="max-h-60 overflow-y-auto p-1">
        {items.slice(0, 40).map((i) => (
          <button
            key={i.k}
            type="button"
            onClick={() => onPick(i.insert)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-ink hover:bg-sunken"
          >
            <span className="w-9 shrink-0 text-2xs uppercase text-ink-3">{i.kind}</span>
            <span className="truncate">{i.label}</span>
          </button>
        ))}
        {!items.length && <div className="px-2 py-2 text-sm text-ink-3">Nothing matches</div>}
      </div>
    </div>
  );
}

/**
 * The composer: text, Attach docs (copied into the chat folder), Mention (@app, @role, @doc), the scope chip and
 * Rivet's routed model. `ensureChat` creates the chat on the first send or attach.
 */
export function Composer({
  chatId,
  scope,
  onScope,
  ensureChat,
  context,
  draft,
  autoSend,
  focusKey,
}: {
  chatId: string | null;
  scope: Scope;
  onScope: (s: Scope) => void;
  ensureChat: () => Promise<string>;
  context?: PageCtx;
  draft?: string;
  autoSend?: boolean;
  focusKey?: number;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [text, setText] = useState(draft ?? '');
  const [files, setFiles] = useState<{ name: string; kind: string; size: number }[]>([]);
  const [mention, setMention] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const { data: model } = useQuery(trpc.chat.model.queryOptions());
  // Same query as useChat (shared cache): whether Rivet is answering right now, for the Stop button.
  const { data: live } = useQuery({ ...trpc.chat.get.queryOptions({ id: chatId ?? '' }), enabled: !!chatId });
  const busy = !!chatId && !!live?.busy;
  const stop = useMutation(
    trpc.chat.stop.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.chat.pathKey() }),
      onError: (e) => toast.error(e.message),
    }),
  );
  const attach = useMutation(trpc.chat.attach.mutationOptions({ onError: (e) => toast.error(e.message) }));
  const send = useMutation(
    trpc.chat.send.mutationOptions({
      onSuccess: () => {
        setText('');
        setFiles([]);
        void qc.invalidateQueries({ queryKey: trpc.chat.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const go = async (body = text) => {
    if (!body.trim() || send.isPending) return;
    const id = await ensureChat();
    send.mutate({ chatId: id, text: body, attachments: files.map((f) => f.name), context });
  };
  // A draft from ⌘K or the panel: put it in, and send it when asked.
  const sentFor = useRef<number | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per open (focusKey)
  useEffect(() => {
    if (draft !== undefined) setText(draft);
    area.current?.focus();
    if (autoSend && draft?.trim() && sentFor.current !== focusKey) {
      sentFor.current = focusKey;
      void go(draft);
    }
  }, [focusKey]);
  const appId = scope.startsWith('app:') ? scope.slice(4) : null;
  return (
    <div
      className="@container relative flex flex-col gap-2.5 rounded-xl bg-sunken px-3.5 pt-3 pb-2.5"
      data-testid="composer"
      data-chat={chatId ?? undefined}
    >
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((f) => (
            <AttachmentChip
              key={f.name}
              a={{ ...f, kind: f.kind as 'pdf' }}
              onRemove={() => setFiles((xs) => xs.filter((x) => x.name !== f.name))}
            />
          ))}
        </div>
      )}
      <textarea
        ref={area}
        value={text}
        rows={2}
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value.endsWith('@')) setMention(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void go();
          }
        }}
        placeholder={PLACEHOLDER[scope.startsWith('app:') ? 'app' : scope]}
        aria-label="Message Rivet"
        className="min-h-[40px] w-full resize-none bg-transparent text-base leading-[21px] text-ink outline-none! placeholder:text-ink-3"
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={async () => {
            const id = await ensureChat();
            const got = await attach.mutateAsync({ chatId: id });
            setFiles((xs) => [...xs, ...got.map((g) => ({ name: g.name, kind: g.kind, size: g.size }))]);
          }}
          aria-label="Attach docs"
          title="Attach docs, sheets or images"
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 text-sm text-ink-2 hover:bg-surface hover:text-ink"
        >
          <Paperclip size={13} /> <span className="hidden @min-[480px]:inline">Attach docs</span>
        </button>
        <button
          type="button"
          onClick={() => setMention((v) => !v)}
          aria-label="Mention"
          title="Mention an app, role or doc"
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 text-sm text-ink-2 hover:bg-surface hover:text-ink"
        >
          <AtSign size={13} /> <span className="hidden @min-[480px]:inline">Mention</span>
        </button>
        {mention && (
          <Mention
            appId={appId}
            onPick={(s) => {
              setMention(false);
              if (s)
                setText((t) => `${t.replace(/@$/, '')}${t && !t.endsWith(' ') && !t.endsWith('@') ? ' ' : ''}${s} `);
              area.current?.focus();
            }}
          />
        )}
        <span className="flex-1" />
        <Select
          aria-label="Scope"
          size="sm"
          value={scope}
          onValue={(v) => onScope(v as Scope)}
          wrapClassName="min-w-0 max-w-[150px]"
        >
          <option value="new">New app</option>
          <option value="all">All apps</option>
          {apps.map((a) => (
            <option key={a.id} value={`app:${a.id}`}>
              {a.name}
            </option>
          ))}
        </Select>
        <span
          className="shrink-0 whitespace-nowrap rounded-md bg-claude-soft px-2 py-0.5 text-sm text-claude-ink"
          title="Rivet's routed model"
        >
          {model?.label ?? 'Opus'}
          {scope === 'new' ? ' · Rivet' : ''}
        </span>
        {busy && (
          <button
            type="button"
            onClick={() => chatId && stop.mutate({ id: chatId })}
            disabled={stop.isPending}
            aria-label="Stop Rivet"
            title="Stop Rivet's answer (your next message picks up from here)"
            data-testid="rivet-stop"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-surface px-3 text-sm font-medium text-ink hover:bg-hover disabled:opacity-40"
          >
            <Square size={11} className="fill-current" /> Stop
          </button>
        )}
        <button
          type="button"
          onClick={() => void go()}
          disabled={!text.trim() || send.isPending}
          aria-label="Send"
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink text-on-ink hover:bg-ink/90 disabled:opacity-40"
        >
          <ArrowUp size={15} />
        </button>
      </div>
    </div>
  );
}

/** Messages, the live status line and an empty state. */
export function Messages({
  data,
  compact,
  empty,
  onChange,
}: {
  data: ChatData | undefined;
  compact?: boolean;
  empty?: ReactNode;
  onChange?: () => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  const n = data?.messages.length ?? 0;
  const status = data?.chat.status;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on new messages and status changes
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [n, status]);
  if (!data || n === 0) return <>{empty}</>;
  return (
    <div className={cx('flex flex-col', compact ? 'gap-3' : 'gap-4')}>
      {data.messages.map((m) => {
        const turn = m.role === 'rivet' ? data.turns?.[m.id] : undefined;
        return (
          <div key={m.id} className="flex flex-col gap-1.5">
            <MessageRow m={m} data={data} compact={compact} onChange={onChange} />
            {turn && <TurnMeta turn={turn} compact={compact} />}
          </div>
        );
      })}
      {status && <StatusLine text={status} />}
      <div ref={end} />
    </div>
  );
}

/** Under a Rivet reply: the model and account that generated it, and what the router fell back from. */
function TurnMeta({ turn, compact }: { turn: ChatData['turns'][string]; compact?: boolean }) {
  return (
    <div
      data-testid="turn-meta"
      className={cx('flex min-w-0 items-center gap-1.5 text-2xs text-ink-3', !compact && 'pl-[52px]')}
      title={`Generated by ${turn.model} on ${turn.account}${turn.fallbackFrom ? ` (fallback from ${turn.fallbackFrom})` : ''}`}
    >
      <span className="truncate">
        {turn.model} · {turn.account}
      </span>
      {turn.fallbackFrom && (
        <span className="shrink-0 rounded-sm bg-research-soft px-1 font-medium text-research-ink">
          fallback from {turn.fallbackFrom}
        </span>
      )}
    </div>
  );
}
