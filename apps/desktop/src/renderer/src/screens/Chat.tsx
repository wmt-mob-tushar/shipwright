import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { Globe, MessageSquare, Pencil, Plus, Sparkles, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Avatar } from '../components/ui';
import { cx } from '../lib/format';
import { appTone } from '../lib/theme';
import { useTRPC } from '../lib/trpc';
import { useChatRefresh } from './chat/parts';
import { BriefRail, ChangeSetRail, latestChangeSet, TipsRail } from './chat/Rails';
import { Composer, Messages, type Scope, useChat } from './chat/Thread';

/** Recent chats (left rail): New chat and the label stay on top while the list scrolls; rename and delete per row. */
function Recent({ active }: { active: string | null }) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const refresh = useChatRefresh();
  const { data: chats = [] } = useQuery(trpc.chat.list.queryOptions());
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const rename = useMutation(
    trpc.chat.rename.mutationOptions({
      onSuccess: () => {
        setEditing(null);
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const remove = useMutation(
    trpc.chat.remove.mutationOptions({
      onSuccess: (_r, v) => {
        setConfirming(null);
        refresh();
        if (v.id === active) void navigate({ to: '/chat/{-$chatId}', params: { chatId: undefined } });
        toast.success('Chat deleted');
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const saveTitle = () => {
    if (!editing) return;
    const title = editing.title.replace(/\s+/g, ' ').trim().slice(0, 80);
    const cur = chats.find((c) => c.id === editing.id)?.title;
    if (!title || title === cur) setEditing(null);
    else rename.mutate({ id: editing.id, title });
  };
  const iconBtn =
    'flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-surface hover:text-ink focus-visible:opacity-100';
  return (
    <div className="flex flex-col gap-0.5" data-testid="chat-recent">
      <div className="sticky top-0 z-10 flex flex-col gap-2 bg-bg pb-1">
        <button
          type="button"
          onClick={() => void navigate({ to: '/chat/{-$chatId}', params: { chatId: undefined } })}
          className="flex items-center justify-center gap-1.5 rounded-lg bg-ink px-3 py-2 text-md font-medium text-on-ink hover:bg-ink/90"
        >
          <Plus size={14} /> New chat
        </button>
        <div className="px-1 pt-3 text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">Recent</div>
      </div>
      {chats.length === 0 && <div className="px-1 text-sm text-ink-3">Your chats with Rivet show here.</div>}
      {chats.map((c) => {
        const app = apps.find((a) => a.id === c.appId);
        const icon =
          c.scope === 'new' ? (
            <Sparkles size={15} className="text-plan" />
          ) : c.scope === 'all' ? (
            <Globe size={15} className="text-qa" />
          ) : (
            <MessageSquare size={15} style={{ color: appTone(app?.color).fg }} />
          );
        const sub =
          c.scope === 'new'
            ? 'New app'
            : c.scope === 'all'
              ? `Global${c.apps ? ` · ${c.apps} apps` : ''}`
              : (c.appName ?? 'App');
        if (confirming === c.id)
          return (
            <div
              key={c.id}
              role="alertdialog"
              aria-label={`Delete ${c.title}?`}
              className="flex flex-col gap-2 rounded-lg bg-dev-tint px-2.5 py-2"
            >
              <span className="text-sm text-ink">
                Delete <span className="font-medium">{c.title}</span>? Its messages and attached files go too.
              </span>
              <span className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => remove.mutate({ id: c.id })}
                  disabled={remove.isPending}
                  className="rounded-md bg-dev px-2.5 py-1 text-xs font-medium text-on-ink hover:bg-dev/90 disabled:opacity-50"
                >
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(null)}
                  className="rounded-md px-2.5 py-1 text-xs text-ink-2 hover:bg-sunken hover:text-ink"
                >
                  Cancel
                </button>
              </span>
            </div>
          );
        if (editing?.id === c.id)
          return (
            <div key={c.id} className="flex items-center gap-2.5 rounded-lg bg-sunken px-2.5 py-2">
              <span className="shrink-0">{icon}</span>
              <input
                // biome-ignore lint/a11y/noAutofocus: rename opens to be typed into
                autoFocus
                aria-label="Chat name"
                value={editing.title}
                maxLength={80}
                onChange={(e) => setEditing({ id: c.id, title: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveTitle();
                  if (e.key === 'Escape') setEditing(null);
                }}
                onBlur={saveTitle}
                className="min-w-0 flex-1 bg-transparent text-md font-medium text-ink outline-none!"
              />
            </div>
          );
        return (
          <div
            key={c.id}
            className={cx(
              'group flex items-center gap-1 rounded-lg pr-1',
              c.id === active ? 'bg-sunken' : 'hover:bg-sunken/60',
            )}
          >
            <button
              type="button"
              onClick={() => void navigate({ to: '/chat/{-$chatId}', params: { chatId: c.id } })}
              aria-current={c.id === active ? 'page' : undefined}
              className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2.5 py-2 text-left"
            >
              <span className="mt-0.5 shrink-0">{icon}</span>
              <span className="flex min-w-0 flex-col gap-px">
                <span className="truncate text-md font-medium text-ink">{c.title}</span>
                <span className="truncate text-xs text-ink-3">{sub}</span>
              </span>
            </button>
            <span className="flex shrink-0 gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
              <button
                type="button"
                aria-label={`Rename ${c.title}`}
                title="Rename"
                onClick={() => setEditing({ id: c.id, title: c.title })}
                className={iconBtn}
              >
                <Pencil size={12} />
              </button>
              <button
                type="button"
                aria-label={`Delete ${c.title}`}
                title="Delete"
                onClick={() => setConfirming(c.id)}
                className={cx(iconBtn, 'hover:text-dev')}
              >
                <Trash2 size={12} />
              </button>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Guided / Autopilot toggle (chat header and the app Pipeline). */
export function ModeToggle({
  mode,
  onChange,
}: {
  mode: 'guided' | 'autopilot';
  onChange: (m: 'guided' | 'autopilot') => void;
}) {
  const item = (on: boolean) =>
    cx(
      'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm',
      on ? 'bg-surface font-semibold text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
    );
  return (
    <fieldset className="flex shrink-0 rounded-lg border-0 bg-sunken p-0.5" aria-label="Mode">
      <button
        type="button"
        aria-pressed={mode === 'guided'}
        className={item(mode === 'guided')}
        onClick={() => onChange('guided')}
      >
        Guided · stop at gates
      </button>
      <button
        type="button"
        aria-pressed={mode === 'autopilot'}
        className={item(mode === 'autopilot')}
        onClick={() => onChange('autopilot')}
        title="Approves G1–G5 when every check passes; always stops for keys, accounts, budget ≥80%, the G6 send and G7 submit"
      >
        <Zap size={13} className={mode === 'autopilot' ? 'text-research' : ''} /> Autopilot
      </button>
    </fieldset>
  );
}

/** Screen 13 / 17: Ask Rivet, full page. */
export function ChatPage() {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const refresh = useChatRefresh();
  const { chatId } = useParams({ strict: false }) as { chatId?: string };
  const id = chatId ?? null;
  const q = useChat(id);
  const data = q.data;
  const [localScope, setLocalScope] = useState<Scope>('new');
  const [draft, setDraft] = useState<{ text: string; n: number }>({ text: '', n: 0 });
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const create = useMutation(trpc.chat.create.mutationOptions());
  const setScope = useMutation(trpc.chat.setScope.mutationOptions({ onSuccess: refresh }));
  const setMode = useMutation(
    trpc.chat.setMode.mutationOptions({ onSuccess: refresh, onError: (e) => toast.error(e.message) }),
  );
  const scope = (data?.chat.scope ?? localScope) as Scope;
  const ensureChat = async () => {
    if (id) return id;
    const c = await create.mutateAsync({ scope });
    void navigate({ to: '/chat/{-$chatId}', params: { chatId: c.id }, replace: true });
    return c.id;
  };
  const cs = data ? latestChangeSet(data) : null;
  const mode = (data?.appMode ?? data?.chat.mode ?? 'guided') as 'guided' | 'autopilot';
  const title = data?.chat.title ?? (scope === 'new' ? 'New app' : scope === 'all' ? 'All apps' : 'New chat');
  const appForScope = scope.startsWith('app:') ? apps.find((a) => `app:${a.id}` === scope) : undefined;
  return (
    <div className="grid h-[calc(100vh-104px)] min-h-[560px] grid-cols-1 gap-5 lg:grid-cols-[230px_minmax(0,1fr)] xl:grid-cols-[230px_minmax(0,1fr)_300px]">
      <aside className="hidden min-h-0 overflow-y-auto lg:block">
        <Recent active={id} />
      </aside>

      <section className="flex min-h-0 min-w-0 flex-col gap-4" data-testid="chat-main">
        <header className="flex items-center gap-2.5 border-b border-border pb-3">
          <h1 className="truncate text-[17px] font-semibold tracking-[-0.2px] text-ink">{title}</h1>
          {scope === 'new' && (
            <span className="rounded-md bg-plan-soft px-1.5 py-px text-xs font-medium text-plan">New app</span>
          )}
          {appForScope && (
            <span
              className="rounded-md px-1.5 py-px text-xs font-medium"
              style={{ background: appTone(appForScope.color).soft, color: appTone(appForScope.color).fg }}
            >
              {appForScope.name}
            </span>
          )}
          <span className="flex-1" />
          {scope === 'all' ? (
            <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-sunken p-0.5 text-sm">
              <span className="inline-flex items-center gap-1.5 rounded-md bg-surface px-2.5 py-1 font-semibold text-ink shadow-sm">
                <Globe size={13} /> All apps
              </span>
              {(cs?.rows ?? []).slice(0, 3).map((r) => (
                <span key={r.appId} className="inline-flex items-center gap-1.5 px-2 py-1 text-ink-2">
                  <span className="size-1.5 rounded-full" style={{ background: appTone(r.color).fg }} />
                  {r.app}
                </span>
              ))}
            </div>
          ) : (
            <ModeToggle
              mode={mode}
              onChange={async (m) => {
                const cid = await ensureChat();
                setMode.mutate({ id: cid, mode: m });
              }}
            />
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <Messages
            data={data}
            onChange={() => setDraft((d) => ({ text: 'Change: ', n: d.n + 1 }))}
            empty={
              <div className="flex flex-col items-center gap-3 py-16 text-center">
                <Avatar team="rivet" size={64} />
                <div className="text-lg font-semibold text-ink">
                  {scope === 'new' ? 'Start an app from an idea and your docs' : 'Ask Rivet about your apps'}
                </div>
                <div className="max-w-md text-md text-ink-2">
                  {scope === 'new'
                    ? 'Tell Rivet the idea and attach a deck, a competitor sheet or your brand colours. Rivet drafts the intake, asks a few quick choices and plans the build.'
                    : 'Rivet looks at live data across every app, phase, agent and account, and offers buttons for what to do. Nothing changes until you click.'}
                </div>
              </div>
            }
          />
        </div>

        <Composer
          chatId={id}
          scope={scope}
          onScope={(s) => (id ? setScope.mutate({ id, scope: s }) : setLocalScope(s))}
          ensureChat={ensureChat}
          context={{ route: '/chat' }}
          draft={draft.n ? draft.text : undefined}
          focusKey={draft.n}
        />
      </section>

      <aside className="hidden min-h-0 overflow-y-auto xl:block" data-testid="chat-rail">
        {data && cs ? (
          <ChangeSetRail data={data} cs={cs} />
        ) : data && data.chat.scope !== 'all' ? (
          <BriefRail data={data} />
        ) : (
          <TipsRail onPick={(s) => setDraft((d) => ({ text: s, n: d.n + 1 }))} />
        )}
      </aside>
    </div>
  );
}
