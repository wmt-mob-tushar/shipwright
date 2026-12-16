import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CheckCheck, KeyRound, Split, UserRound } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { AddSecretDialog } from '../../../components/AddSecretDialog';
import { AgentText } from '../../../components/AgentText';
import { FlowLink } from '../../../components/Flow';
import { needLink, useOpenLink } from '../../../components/LiveNotifications';
import { Avatar, Button, inputCls, Tag } from '../../../components/ui';
import { cx, fmtUsd } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { elapsed, shortTask, tok } from './model';

type Need = {
  id: string;
  appId: string | null;
  type: 'SECRET' | 'APPROVAL' | 'DECISION' | 'HUMAN_ONLY';
  title: string;
  detail: string;
  secretName: string | null;
  blocksSession: string | null;
};

const NEED_ICON: Record<Need['type'], ReactNode> = {
  SECRET: <KeyRound size={16} className="text-dev" />,
  APPROVAL: <CheckCheck size={16} className="text-plan" />,
  DECISION: <Split size={16} className="text-research" />,
  HUMAN_ONLY: <UserRound size={16} className="text-ink-2" />,
};

const GATE_ACTION: Record<string, string> = {
  '2': 'Review G2',
  '3': 'Review and sign at G3',
  '4': 'Review designs at G4',
  '5': 'Sign off at G5',
};

/** Right rail, first card: this app's open items, with the one action each needs. */
export function NeedsYou({ appId, appName, needs }: { appId: string; appName: string; needs: Need[] }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const openLink = useOpenLink();
  const [secretNeed, setSecretNeed] = useState<Need | null>(null);
  const resolve = useMutation(
    trpc.needs.resolve.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.needs.pathKey() }),
      onError: (e) => toast.error(e.message),
    }),
  );
  // An agent waiting on a question (ask_user / request_approval): answer it here, it continues at once.
  const { data: asks = [] } = useQuery({ ...trpc.ops.asks.queryOptions(), refetchInterval: 4000 });
  /** Gate approvals carry their gate in the title ("G2 · Research is ready for your review"). */
  const gateOf = (n: Need) => /^G([2-5])\b/.exec(n.title)?.[1] ?? null;

  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface">
      <header className="flex items-center justify-between gap-3 border-b border-border px-[18px] py-[14px]">
        <div className="flex items-center gap-2">
          <Avatar team="rivet" size={28} />
          <h3 className="m-0 text-base font-semibold text-ink">Needs you</h3>
        </div>
        {needs.length > 0 && (
          <Tag tone="dev">
            {needs.length} for {appName}
          </Tag>
        )}
      </header>
      {needs.length === 0 ? (
        <div className="px-4 py-4 text-sm text-ink-3">Nothing is waiting on you for {appName}.</div>
      ) : (
        needs.map((n) => {
          const gate = n.type === 'APPROVAL' ? gateOf(n) : null;
          const ask = asks.find((a) => a.needId === n.id);
          return (
            <div key={n.id} className="flex gap-2.5 border-b border-border px-4 py-3 last:border-b-0">
              <span className="mt-px shrink-0">{NEED_ICON[n.type]}</span>
              <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
                <div className="text-md font-semibold text-ink">{n.title}</div>
                <AgentText text={n.detail} className="text-sm text-ink-2" />
                <div className="flex flex-wrap items-center gap-2 pt-1.5">
                  {ask ? (
                    <AskAnswer ask={ask} />
                  ) : /^Pick .*'s name$/.test(n.title) ? (
                    <NamePick appId={appId} />
                  ) : n.type === 'DECISION' && n.blocksSession ? (
                    // A run that ended asking you something: your reply goes to the agent, which carries on.
                    <ReplyBox
                      pending={resolve.isPending}
                      onSend={(t) => resolve.mutate({ id: n.id, note: t })}
                      onDone={() => resolve.mutate({ id: n.id, note: 'Done' })}
                    />
                  ) : n.type === 'SECRET' ? (
                    <Button kind="primary" onClick={() => setSecretNeed(n)}>
                      Add to keychain
                    </Button>
                  ) : gate ? (
                    <Button
                      kind="primary"
                      onClick={() =>
                        gate === '2'
                          ? void navigate({ to: '/apps/$appId/gate/g2', params: { appId } })
                          : gate === '3'
                            ? void navigate({ to: '/apps/$appId/docs', params: { appId } })
                            : gate === '4'
                              ? void navigate({ to: '/apps/$appId/design', params: { appId } })
                              : void navigate({ to: '/apps/$appId', params: { appId }, search: { gate: 'g5' } })
                      }
                    >
                      {GATE_ACTION[gate]}
                    </Button>
                  ) : (
                    <>
                      {needLink(n) && needLink(n) !== `/apps/${appId}` && (
                        <Button kind="primary" onClick={() => openLink(needLink(n) as string)}>
                          Open
                        </Button>
                      )}
                      <Button onClick={() => resolve.mutate({ id: n.id, note: 'Done' })} disabled={resolve.isPending}>
                        Mark done
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })
      )}
      <AddSecretDialog need={secretNeed} onClose={() => setSecretNeed(null)} />
    </section>
  );
}

/** The app's name, picked right here before any design: the five best checked names, then all of them. */
function NamePick({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const openLink = useOpenLink();
  const { data } = useQuery(trpc.naming.view.queryOptions({ appId }));
  const pick = useMutation(
    trpc.naming.pick.mutationOptions({
      onSuccess: (_r, v) => {
        toast.success(`Named ${v.name}: design starts`);
        for (const k of [trpc.needs.pathKey(), trpc.apps.pathKey(), trpc.pipeline.pathKey(), trpc.naming.pathKey()])
          void qc.invalidateQueries({ queryKey: k });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const top = (data?.ranked ?? []).slice(0, 5);
  return (
    <div className="flex w-full flex-col gap-1.5" data-testid="name-pick">
      {top.map((r) => (
        <button
          key={r.candidate.name}
          type="button"
          disabled={pick.isPending}
          onClick={() => pick.mutate({ appId, name: r.candidate.name })}
          className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-left hover:border-plan"
        >
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-ink text-sm">{r.candidate.name}</span>
            <span className="block truncate text-ink-3 text-xs">
              {r.candidate.storeTitle || r.candidate.tagline || r.candidate.style}
            </span>
          </span>
          <Tag tone={r.final >= 70 ? 'qa' : r.final >= 50 ? 'research' : 'outline'}>{Math.round(r.final)}</Tag>
        </button>
      ))}
      <Button kind="ghost" onClick={() => openLink(`/apps/${appId}/marketing`)}>
        All {data?.ranked.length ?? ''} names, checks and palettes
      </Button>
    </div>
  );
}

const CHANGE_TONE = { docs: 'research', applied: 'qa', failed: 'dev', reverted: 'outline' } as const;
const CHANGE_LABEL = { docs: 'Updating docs', applied: 'Applied', failed: 'Failed', reverted: 'Reverted' } as const;

/**
 * Right rail: changes you asked for after work exists. Each is applied where it lands: the plan documents are updated
 * in place, then only the modules it touches amend their code (no full re-run). Ask Rivet makes them too.
 */
export function ChangesCard({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: changes = [] } = useQuery({ ...trpc.pipeline.changes.queryOptions({ appId }), refetchInterval: 5000 });
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const refresh = () => {
    for (const k of [trpc.pipeline.pathKey(), trpc.sessions.pathKey()]) void qc.invalidateQueries({ queryKey: k });
  };
  const make = useMutation(
    trpc.pipeline.change.mutationOptions({
      onSuccess: () => {
        toast.success('Change started: documents first, then only the modules it touches');
        setOpen(false);
        setTitle('');
        setText('');
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const revert = useMutation(
    trpc.pipeline.revertChange.mutationOptions({
      onSuccess: () => {
        toast.success('Change reverted');
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface" data-testid="changes-card">
      <header className="flex items-center justify-between gap-3 border-b border-border px-[18px] py-[14px]">
        <h3 className="m-0 font-semibold text-base text-ink">Changes</h3>
        <Button size="sm" kind={open ? 'ghost' : 'secondary'} onClick={() => setOpen(!open)}>
          {open ? 'Cancel' : 'Ask for a change'}
        </Button>
      </header>
      {open && (
        <form
          className="flex flex-col gap-2 border-b border-border px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            make.mutate({ appId, title: title.trim(), instruction: text.trim(), modules: [], docs: true });
          }}
        >
          <input
            aria-label="Change title"
            className={cx(inputCls, 'w-full')}
            placeholder="e.g. Stripe instead of in-app purchase"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <textarea
            aria-label="What to change"
            className={cx(inputCls, 'h-24 w-full')}
            placeholder="What to change and why. The plan documents are updated in place, then only the modules it touches amend their code."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Button
            type="submit"
            kind="primary"
            disabled={title.trim().length < 3 || text.trim().length < 3 || make.isPending}
          >
            Apply change
          </Button>
        </form>
      )}
      {changes.length === 0 && !open ? (
        <div className="px-4 py-4 text-ink-3 text-sm">
          Want something different? Ask here or in Ask Rivet: only what it touches is redone.
        </div>
      ) : (
        changes.slice(0, 6).map((c) => (
          <div key={c.id} className="flex flex-col gap-1 border-b border-border px-4 py-3 last:border-b-0">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-semibold text-ink text-sm">{c.title}</span>
              <Tag tone={CHANGE_TONE[c.status]}>{CHANGE_LABEL[c.status]}</Tag>
            </div>
            {c.result.slice(-2).map((r) => (
              <div key={r} className="text-ink-2 text-xs">
                {r}
              </div>
            ))}
            {c.status !== 'reverted' && (
              <div>
                <Button
                  size="sm"
                  kind="ghost"
                  disabled={revert.isPending}
                  onClick={() => revert.mutate({ appId, id: c.id })}
                >
                  Revert
                </Button>
              </div>
            )}
          </div>
        ))
      )}
    </section>
  );
}

function ReplyBox({ pending, onSend, onDone }: { pending: boolean; onSend: (t: string) => void; onDone: () => void }) {
  const [text, setText] = useState('');
  return (
    <form
      className="flex w-full gap-1.5"
      data-testid="need-reply"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSend(text.trim());
      }}
    >
      <input
        aria-label="Your answer"
        className={cx(inputCls, 'min-w-0 flex-1')}
        placeholder="Your answer to the agent"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <Button type="submit" kind="primary" disabled={!text.trim() || pending}>
        Send
      </Button>
      <Button type="button" disabled={pending} onClick={onDone}>
        Mark done
      </Button>
    </form>
  );
}

/** Answer an agent's question: one click on an option, or your own words. */
function AskAnswer({ ask }: { ask: { askId: string; kind: 'question' | 'approval'; options: string[] } }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const answer = useMutation(
    trpc.ops.answer.mutationOptions({
      onSuccess: () => {
        toast.success('Sent: the agent continues');
        for (const k of [trpc.needs.pathKey(), trpc.ops.pathKey()]) void qc.invalidateQueries({ queryKey: k });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const send = (t: string) => t.trim() && answer.mutate({ askId: ask.askId, text: t.trim() });
  return (
    <div className="flex w-full flex-col gap-2" data-testid="ask-answer">
      {ask.options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {ask.options.map((o, i) => (
            <Button
              key={o}
              kind={i === 0 ? 'primary' : 'secondary'}
              disabled={answer.isPending}
              onClick={() => send(o)}
            >
              {o}
            </Button>
          ))}
        </div>
      )}
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <input
          aria-label="Your answer"
          className={cx(inputCls, 'min-w-0 flex-1')}
          placeholder={ask.kind === 'approval' ? 'Changes you want (or click Approve)' : 'Your answer'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" disabled={!text.trim() || answer.isPending}>
          Send
        </Button>
      </form>
    </div>
  );
}

function BudgetRow({ label, value, pct, warn }: { label: string; value: string; pct: number; warn?: boolean }) {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-ink-2">{label}</span>
        <span className="font-mono text-xs text-ink">{value}</span>
      </div>
      <div className="h-[5px] w-full overflow-hidden rounded-[3px] bg-sunken">
        <div className={cx('h-full rounded-[3px]', warn ? 'bg-dev' : 'bg-ink')} style={{ width: `${p}%` }} />
      </div>
    </div>
  );
}

/** Right rail, second card: this month's spend against the app's budget. */
export function AppBudget({
  budgetUsd,
  spend,
  phase,
}: {
  budgetUsd: number;
  spend: { freshTokens: number; cacheTokens: number; costUsd: number } | null;
  phase: { name: string; usd: number } | null;
}) {
  const usd = spend?.costUsd ?? 0;
  const fresh = spend?.freshTokens ?? 0;
  const read = fresh + (spend?.cacheTokens ?? 0);
  const pct = budgetUsd > 0 ? (usd / budgetUsd) * 100 : 0;
  return (
    <section className="flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border border-border bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 text-base font-semibold text-ink">App budget</h3>
        <span className="font-mono text-2xs text-ink-3">This month</span>
      </div>
      <BudgetRow label="Spend" value={`${fmtUsd(usd)} of ${fmtUsd(budgetUsd)}`} pct={pct} warn={pct >= 80} />
      <BudgetRow
        label="Fresh tokens"
        value={`${tok(fresh)} of ${tok(read)} read`}
        pct={read ? (fresh / read) * 100 : 0}
      />
      {phase && (
        <BudgetRow
          label={`${phase.name} phase`}
          value={`${fmtUsd(phase.usd)} of ${fmtUsd(budgetUsd)}`}
          pct={budgetUsd > 0 ? (phase.usd / budgetUsd) * 100 : 0}
          warn={budgetUsd > 0 && phase.usd / budgetUsd >= 0.8}
        />
      )}
      <p className="m-0 text-xs leading-4 text-ink-3">
        Every session of this app counts, cache reads included. Fresh tokens are the ones not served from cache: the
        lower the share, the cheaper the run.
      </p>
    </section>
  );
}

type Live = {
  id: string;
  role: string;
  task: string;
  model: string;
  state: string;
  startedAt: string;
  lastEventAt: string;
};

/** Right rail, third card: sessions of this app that are working right now. */
export function AwakeNow({
  sessions,
  roleOf,
  modelLabel,
  now,
  appName,
}: {
  sessions: Live[];
  roleOf: (role: string) => { label: string; team: string };
  modelLabel: (id: string) => string;
  now: number;
  appName: string;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5 overflow-hidden rounded-xl border border-border bg-surface p-4">
      <h3 className="m-0 text-base font-semibold text-ink">Awake now</h3>
      {sessions.length === 0 ? (
        <div className="text-sm text-ink-3">No agent is working on {appName} right now.</div>
      ) : (
        sessions.map((s) => {
          const r = roleOf(s.role);
          return (
            <Link
              key={s.id}
              to="/agents/sessions"
              search={{ id: s.id }}
              className="-mx-1 flex items-center gap-2 rounded-lg px-1 py-0.5 hover:bg-sunken"
            >
              <Avatar team={r.team} size={28} />
              <span className="min-w-0 flex-1 truncate text-sm text-ink">
                {r.label} · {shortTask(s.task)}
              </span>
              <FlowLink active={['starting', 'running'].includes(s.state)} width={22} />
              <span className="shrink-0 text-xs text-ink-3">{modelLabel(s.model)}</span>
              <span className="shrink-0 font-mono text-xs text-ink-3">{elapsed(s, now)} min</span>
            </Link>
          );
        })
      )}
    </section>
  );
}
