import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import {
  Check,
  CircleCheck,
  CirclePause,
  CircleX,
  Clock,
  FileDiff,
  FileText,
  Image as ImageIcon,
  LoaderCircle,
  Play,
  ShieldCheck,
  Sparkles,
  Table,
  Undo2,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button, Modal } from '../../components/ui';
import { cx } from '../../lib/format';
import { appTone } from '../../lib/theme';
import { type AppRouter, useTRPC } from '../../lib/trpc';
import { MarkdownView } from '../app/documents/markdown';
import { NamesPart } from './NamesPart';

type Out = inferRouterOutputs<AppRouter>;
export type ChatData = Out['chat']['get'];
export type Msg = ChatData['messages'][number];
export type Part = Msg['parts'][number];
type P<T extends Part['type']> = Extract<Part, { type: T }>;

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];

/** Refreshes the chat queries after an action. */
export function useChatRefresh() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: trpc.chat.pathKey() });
    for (const k of [trpc.apps.pathKey(), trpc.pipeline.pathKey(), trpc.needs.pathKey(), trpc.sessions.pathKey()])
      void qc.invalidateQueries({ queryKey: k });
  };
}

export function useApply(onDone?: () => void) {
  const trpc = useTRPC();
  const refresh = useChatRefresh();
  return useMutation(
    trpc.chat.confirm.mutationOptions({
      onSuccess: () => {
        refresh();
        onDone?.();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
}

// ---------- attachments ----------

const FILE_ICON: Record<string, ReactNode> = {
  pdf: <FileText size={13} />,
  sheet: <Table size={13} />,
  image: <ImageIcon size={13} />,
  md: <FileText size={13} />,
  other: <FileText size={13} />,
};
const kb = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} kB`;

export function AttachmentChip({
  a,
  onUser,
  onRemove,
}: {
  a: Pick<P<'attachment'>, 'name' | 'kind' | 'size'>;
  onUser?: boolean;
  onRemove?: () => void;
}) {
  const sub = a.kind === 'image' && /brand|logo|palette|colou?r/i.test(a.name) ? 'palette' : kb(a.size);
  return (
    <span
      className={cx(
        'inline-flex max-w-[220px] items-center gap-2 rounded-lg px-2.5 py-1.5',
        onUser ? 'bg-on-ink/10 text-on-ink' : 'border border-border bg-bg text-ink',
      )}
    >
      <span className={onUser ? 'text-on-ink/80' : 'text-ink-2'}>{FILE_ICON[a.kind]}</span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium">{a.name}</span>
        <span className={cx('text-2xs', onUser ? 'text-on-ink/60' : 'text-ink-3')}>{sub}</span>
      </span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="ml-1 text-xs text-ink-3 hover:text-ink"
          aria-label={`Remove ${a.name}`}
        >
          ×
        </button>
      )}
    </span>
  );
}

// ---------- choices ----------

function Choices({ part, messageId }: { part: P<'choices'>; messageId: string }) {
  const trpc = useTRPC();
  const refresh = useChatRefresh();
  const choose = useMutation(trpc.chat.choose.mutationOptions({ onSuccess: refresh }));
  return (
    <div className="flex flex-col gap-2.5">
      <div className="text-md font-semibold text-ink">
        {WORDS[part.rows.length] ?? part.rows.length} quick choice{part.rows.length === 1 ? '' : 's'}:
      </div>
      {part.rows.map((r) => (
        <div key={r.key} className="flex flex-wrap items-center gap-2" data-testid={`choice-${r.key}`}>
          <span className="w-20 shrink-0 text-md text-ink-3">{r.label}</span>
          {r.options.map((o) => {
            const on = r.selected === o;
            return (
              <button
                key={o}
                type="button"
                aria-pressed={on}
                onClick={() => choose.mutate({ messageId, key: r.key, option: o })}
                className={cx(
                  'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-md font-medium transition-colors',
                  on ? 'bg-ink text-on-ink' : 'border border-border bg-sunken text-ink hover:border-border-strong',
                )}
              >
                {on && <Sparkles size={12} />}
                {o}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ---------- plan card ----------

const PHASE_DOT: Record<string, string> = {
  P0: 'bg-ink',
  P1: 'bg-ink-3',
  P2: 'bg-research',
  P3: 'bg-plan',
  P4: 'bg-plan',
  P5: 'bg-dev',
  P6: 'bg-ink',
};

function PlanCard({ part, data, onChange }: { part: P<'plan'>; data: ChatData; onChange?: () => void }) {
  const apply = useApply();
  const navigate = useNavigate();
  const [full, setFull] = useState(false);
  const p = data.proposals[part.proposalId];
  const done = p?.status === 'applied';
  const appId = (p?.result as { appId?: string } | null)?.appId ?? data.chat.appId;
  const modules = ((p?.payload as { input?: { modules?: string[] } })?.input?.modules ?? []) as string[];
  const kpi = (v: ReactNode, sub: string) => (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[18px] font-semibold tracking-[-0.2px] text-ink">{v}</span>
      <span className="text-xs text-ink-3">{sub}</span>
    </div>
  );
  return (
    <div className="flex flex-col gap-3" data-testid="plan-card">
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-bg p-3.5">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {kpi(`${part.modules} modules`, part.modulesNote)}
          {kpi(`~$${part.usd}`, `range $${part.usdLow}–$${part.usdHigh}`)}
          {kpi(`~${part.hours} h`, 'agent time')}
          {kpi(`${part.gates} gates`, part.autoGates ? `${part.autoGates} on autopilot` : 'you approve each')}
        </div>
        <div className="flex flex-wrap gap-1">
          {part.phases.map((ph) => (
            <span
              key={ph.id}
              className={cx(
                'inline-flex items-center gap-1 rounded-full px-[7px] py-0.5 text-xs font-medium',
                ph.state === 'skip'
                  ? 'border border-border text-ink-3'
                  : ph.state === 'you'
                    ? 'bg-research-soft text-ink'
                    : 'border border-border bg-surface text-ink',
              )}
            >
              <span
                className={cx(
                  'size-1.5 rounded-full',
                  ph.state === 'skip' ? 'bg-ink-3/50' : (PHASE_DOT[ph.id] ?? 'bg-ink'),
                )}
              />
              {ph.label}
            </span>
          ))}
        </div>
        {full && modules.length > 0 && (
          <ol className="list-decimal pl-5 text-sm text-ink-2">
            {modules.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ol>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          kind="primary"
          size="md"
          disabled={done || apply.isPending || p?.status === 'undone'}
          onClick={() => apply.mutate({ proposalId: part.proposalId })}
        >
          <Play size={13} />
          {done ? 'Building' : apply.isPending ? 'Starting…' : 'Start building'}
        </Button>
        <Button
          size="md"
          onClick={() => (appId ? void navigate({ to: '/apps/$appId/plan', params: { appId } }) : setFull((v) => !v))}
        >
          Review full plan
        </Button>
        <Button size="md" onClick={onChange} disabled={done}>
          Change something
        </Button>
      </div>
    </div>
  );
}

// ---------- change set ----------

export function TeamAvatars({ teams, size = 26 }: { teams: string[]; size?: number }) {
  return (
    <span className="flex -space-x-1.5">
      {teams.map((t) => (
        <span key={t} className="rounded-full ring-2 ring-surface">
          <Avatar team={t} size={size} />
        </span>
      ))}
    </span>
  );
}

function ChangeSet({ part, data }: { part: P<'changeset'>; data: ChatData }) {
  const trpc = useTRPC();
  const p = data.proposals[part.proposalId];
  const applied = p?.status === 'applied';
  const [picking, setPicking] = useState(false);
  const [keep, setKeep] = useState<string[]>(part.rows.map((r) => r.appId));
  const [preview, setPreview] = useState(false);
  const apply = useApply(() => setPicking(false));
  const diffs = useQuery({ ...trpc.chat.preview.queryOptions({ proposalId: part.proposalId }), enabled: preview });
  const pickedIds = picking ? keep : part.rows.map((r) => r.appId);
  return (
    <div className="flex flex-col gap-3" data-testid="change-set">
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="grid grid-cols-[140px_minmax(0,1fr)_56px_64px] gap-3 bg-bg px-3 py-2 text-xs font-medium text-ink-3">
          <span>App</span>
          <span>What changes</span>
          <span>Who</span>
          <span className="text-right">Cost</span>
        </div>
        {part.rows.map((r) => {
          const tone = appTone(r.color);
          const off = picking && !keep.includes(r.appId);
          return (
            <div
              key={r.appId}
              className={cx(
                'grid grid-cols-[140px_minmax(0,1fr)_56px_64px] items-center gap-3 border-t border-border px-3 py-2.5',
                off && 'opacity-40',
              )}
            >
              <span className="flex min-w-0 items-center gap-2 text-md font-semibold text-ink">
                {picking && (
                  <input
                    type="checkbox"
                    aria-label={`Include ${r.app}`}
                    checked={keep.includes(r.appId)}
                    onChange={(e) =>
                      setKeep((k) => (e.target.checked ? [...k, r.appId] : k.filter((x) => x !== r.appId)))
                    }
                  />
                )}
                <span className="size-2 shrink-0 rounded-full" style={{ background: tone.fg }} />
                <span className="truncate">{r.app}</span>
              </span>
              <span className="text-sm leading-[17px] text-ink-2">{r.what}</span>
              <TeamAvatars teams={r.teams.length ? r.teams : ['rivet']} size={26} />
              <span className="text-right font-mono text-sm text-ink">${r.usd.toFixed(2)}</span>
            </div>
          );
        })}
      </div>
      {part.callout && (
        <div className="flex gap-2.5 rounded-lg bg-qa-soft px-3 py-2.5 text-sm leading-[18px] text-qa">
          <ShieldCheck size={15} className="mt-px shrink-0" />
          <span>{part.callout}</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {applied ? (
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-qa-soft px-3 py-1.5 text-md font-medium text-qa">
            <Check size={14} /> Applied
          </span>
        ) : p?.status === 'undone' ? (
          <span className="rounded-lg bg-sunken px-3 py-1.5 text-md text-ink-2">Undone</span>
        ) : (
          <>
            <Button
              kind="primary"
              size="md"
              disabled={apply.isPending || pickedIds.length === 0}
              onClick={() =>
                apply.mutate({
                  proposalId: part.proposalId,
                  appIds: picking ? keep : undefined,
                  alsoNewApps: data.alsoNewApps,
                })
              }
            >
              <Check size={14} />
              {picking ? `Apply to ${keep.length}` : `Apply to all ${part.rows.length}`}
            </Button>
            <Button size="md" onClick={() => setPicking((v) => !v)}>
              {picking ? 'All apps' : 'Pick apps'}
            </Button>
          </>
        )}
        <Button size="md" onClick={() => setPreview(true)}>
          <FileDiff size={14} /> Preview diffs
        </Button>
      </div>
      <Modal open={preview} onClose={() => setPreview(false)} title="Preview diffs">
        <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto text-sm" data-testid="diff-preview">
          {diffs.data?.defaults.length ? (
            <div className="flex flex-col gap-1">
              <div className="font-semibold text-ink">Settings › Defaults</div>
              {diffs.data.defaults.map((d) => (
                <div key={d.key} className="font-mono text-xs">
                  <span className="text-dev">
                    - {d.key}: {String(d.from ?? '(unset)')}
                  </span>
                  <br />
                  <span className="text-qa">
                    + {d.key}: {d.to}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {diffs.data?.notes.map((n) => (
            <div key={n.app} className="flex flex-col gap-1">
              <div className="font-semibold text-ink">
                {n.app} <span className="font-mono text-xs font-normal text-ink-3">+ {n.file}</span>
              </div>
              <pre className="whitespace-pre-wrap rounded-lg bg-code-bg p-2.5 font-mono text-xs text-ink-2">
                {n.text}
              </pre>
            </div>
          ))}
          {!diffs.data && <div className="text-ink-3">Loading…</div>}
        </div>
      </Modal>
    </div>
  );
}

// ---------- status list, looked-at chips, action buttons ----------

const STATUS_ICON: Record<string, ReactNode> = {
  done: <CircleCheck size={15} className="text-qa" />,
  running: <LoaderCircle size={15} className="animate-spin text-plan motion-reduce:animate-none" />,
  waiting: <CirclePause size={15} className="text-research" />,
  queued: <Clock size={15} className="text-ink-3" />,
  failed: <CircleX size={15} className="text-dev" />,
};

function StatusList({ part }: { part: P<'status'> }) {
  return (
    <ul className="flex flex-col gap-2" data-testid="status-list">
      {part.items.map((i) => (
        <li key={i.text} className="flex items-start gap-2.5 text-md text-ink">
          <span className="mt-px shrink-0">{STATUS_ICON[i.state]}</span>
          <span>{i.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Looked({ part }: { part: P<'looked'> }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="looked-at">
      <span className="text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">Looked at</span>
      {part.items.map((i) => (
        <span key={i} className="rounded-full border border-border px-2 py-px text-xs text-ink-2">
          {i}
        </span>
      ))}
    </div>
  );
}

function Action({ part, data }: { part: P<'action'>; data: ChatData }) {
  const trpc = useTRPC();
  const refresh = useChatRefresh();
  const apply = useApply();
  const dismiss = useMutation(trpc.chat.dismiss.mutationOptions({ onSuccess: refresh }));
  const p = data.proposals[part.proposalId];
  const status = p?.status ?? 'open';
  return (
    <div
      className="flex flex-wrap items-center gap-2.5 rounded-lg border border-border bg-bg px-3 py-2"
      data-testid="action"
    >
      <span className="min-w-0 flex-1 text-sm text-ink-2">{part.summary}</span>
      {status === 'open' ? (
        <>
          <Button kind="ghost" onClick={() => dismiss.mutate({ proposalId: part.proposalId })}>
            Not now
          </Button>
          <Button
            kind="primary"
            disabled={apply.isPending}
            onClick={() => apply.mutate({ proposalId: part.proposalId })}
          >
            {part.label}
          </Button>
        </>
      ) : (
        <span
          className={cx(
            'rounded-md px-2 py-0.5 text-xs font-medium',
            status === 'applied'
              ? 'bg-qa-soft text-qa'
              : status === 'failed'
                ? 'bg-dev-soft text-dev'
                : 'bg-sunken text-ink-3',
          )}
        >
          {status === 'applied'
            ? 'Done'
            : status === 'failed'
              ? 'Failed'
              : status === 'dismissed'
                ? 'Dismissed'
                : 'Undone'}
        </span>
      )}
    </div>
  );
}

// ---------- messages ----------

function Paragraphs({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/\n{2,}/)
        .filter((x) => x.trim())
        .map((para, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs of one message never reorder
          <p key={i} className="whitespace-pre-wrap">
            {para}
          </p>
        ))}
    </>
  );
}

export function MessageRow({
  m,
  data,
  compact,
  onChange,
}: {
  m: Msg;
  data: ChatData;
  compact?: boolean;
  onChange?: () => void;
}) {
  if (m.role === 'user') {
    const files = m.parts.filter((p): p is P<'attachment'> => p.type === 'attachment');
    return (
      <div className="flex justify-end" data-testid="msg-user">
        <div
          className={cx(
            'flex max-w-[88%] flex-col gap-2.5 rounded-xl bg-ink px-4 py-3 text-base leading-[21px] text-on-ink',
            !compact && 'max-w-[440px]',
          )}
        >
          <Paragraphs text={m.text} />
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {files.map((f) => (
                <AttachmentChip key={f.name} a={f} onUser />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
  const looked = m.parts.filter((p): p is P<'looked'> => p.type === 'looked');
  const rest = m.parts.filter((p) => p.type !== 'looked');
  return (
    <div className="flex items-start gap-3" data-testid="msg-rivet">
      {!compact && (
        <span className="shrink-0 rounded-full">
          <Avatar team="rivet" size={40} />
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-3.5 rounded-xl border border-border bg-surface px-4 py-3.5 text-base leading-[21px] text-ink">
        {m.text && (
          // Rivet's replies are markdown: bold, lists, tables, code (rendered, never raw HTML).
          <div className="min-w-0 [&_h1]:text-[16px] [&_h2]:text-[15px] [&_p]:my-0" data-testid="msg-markdown">
            <MarkdownView body={m.text} resolve={() => null} onOpen={() => {}} />
          </div>
        )}
        {rest.map((p, i) => {
          const key = `${m.id}-${i}`;
          if (p.type === 'choices') return <Choices key={key} part={p} messageId={m.id} />;
          if (p.type === 'plan') return <PlanCard key={key} part={p} data={data} onChange={onChange} />;
          if (p.type === 'changeset') return <ChangeSet key={key} part={p} data={data} />;
          if (p.type === 'status') return <StatusList key={key} part={p} />;
          if (p.type === 'action') return <Action key={key} part={p} data={data} />;
          if (p.type === 'names') return <NamesPart key={key} part={p} data={data} />;
          if (p.type === 'attachment') return <AttachmentChip key={key} a={p} />;
          return null;
        })}
        {looked.map((p) => (
          <Looked key={`${m.id}-looked`} part={p} />
        ))}
      </div>
    </div>
  );
}

export function StatusLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 pl-[52px] text-sm text-plan" data-testid="rivet-status" aria-live="polite">
      <LoaderCircle size={13} className="animate-spin motion-reduce:animate-none" />
      {text}
    </div>
  );
}

export function UndoButton({ proposalId, disabled }: { proposalId: string; disabled?: boolean }) {
  const trpc = useTRPC();
  const refresh = useChatRefresh();
  const undo = useMutation(
    trpc.chat.undo.mutationOptions({ onSuccess: refresh, onError: (e) => toast.error(e.message) }),
  );
  return (
    <button
      type="button"
      disabled={disabled || undo.isPending}
      onClick={() => undo.mutate({ proposalId })}
      className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-dev-line px-2.5 py-1.5 text-sm font-medium text-dev hover:bg-dev-soft disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Undo2 size={13} /> Undo all changes
    </button>
  );
}
