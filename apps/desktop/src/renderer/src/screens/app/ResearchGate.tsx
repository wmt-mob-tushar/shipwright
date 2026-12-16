import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { ArrowRight, Check, ExternalLink, FileText, Link2, RotateCcw, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useApp } from '../../components/AppHeader';
import { StickyHeader } from '../../components/StickyHeader';
import { Avatar, Button, Empty, Modal, Panel, PanelHeader, Pill, StatePill, Tag } from '../../components/ui';
import { cx, fmtAgo } from '../../lib/format';
import { type AppRouter, useTRPC } from '../../lib/trpc';

type View = inferRouterOutputs<AppRouter>['pipeline']['view'];
type Phase = View['phases'][number];
type Step = Phase['steps'][number];
type ModelInfo = { id: string; label: string; cliAlias?: string };

const RESEARCH_DIR = 'docs/02-research/';

/** A router link that looks like ui.tsx's Button (a button inside a link is not valid HTML). */
const linkBtn = (kind: 'primary' | 'secondary', size: 'sm' | 'md') =>
  cx(
    'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors',
    size === 'sm' ? 'px-[11px] py-[5px] text-sm' : 'px-[14px] py-[7px] text-md',
    kind === 'primary'
      ? 'border border-ink bg-ink text-on-ink hover:bg-ink/90'
      : 'border border-border-strong bg-surface text-ink hover:bg-sunken',
  );

// ---------- verdict.json, read defensively: every field is optional and written by an agent ----------

type Criterion = { name: string; score: number | null; note: string };
type MarketCell = { value: string; basis: string; sources: string[]; estimate: boolean };
type Competitor = { id: string; app: string; price: string; rating: string; reviews: string; gap: string };
type Disagreement = { id: string; topic: string; a: string; b: string; resolution: string };
type Claim = { id: string; claim: string; status: string; source: string };
type Verdict = {
  score: number | null;
  verdict: 'go' | 'narrow' | 'no-go' | null;
  audience: string;
  summary: string;
  criteria: Criterion[];
  market: { key: 'tam' | 'sam' | 'som'; cell: MarketCell }[];
  competitors: Competitor[];
  disagreements: Disagreement[];
  claimsChecked: Claim[];
  swot: { strengths: string[]; weaknesses: string[]; opportunities: string[]; threats: string[] } | null;
  sources: string[];
};

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseFloat(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const urls = (v: unknown): string[] => arr(v).map(str).filter(Boolean);

function readVerdict(raw: unknown): Verdict | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = obj(raw);
  const kind = str(v.verdict)
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  const market = obj(v.market);
  return {
    score: num(v.score),
    verdict: kind === 'go' || kind === 'narrow' || kind === 'no-go' ? kind : kind === 'nogo' ? 'no-go' : null,
    audience: str(v.audience),
    summary: str(v.summary),
    criteria: arr(v.criteria)
      .map(obj)
      .map((c) => ({ name: str(c.name), score: num(c.score), note: str(c.note) }))
      .filter((c) => c.name),
    market: (['tam', 'sam', 'som'] as const)
      .map((key) => {
        const c = obj(market[key] ?? market[key.toUpperCase()]);
        return {
          key,
          cell: { value: str(c.value), basis: str(c.basis), sources: urls(c.sources), estimate: c.estimate === true },
        };
      })
      .filter((m) => m.cell.value || m.cell.basis),
    competitors: arr(v.competitors)
      .map(obj)
      .map((c, i) => ({
        id: `c${i}`,
        app: str(c.app),
        price: str(c.price),
        rating: str(c.rating),
        reviews: str(c.reviews),
        gap: str(c.gap),
      }))
      .filter((c) => c.app),
    disagreements: arr(v.disagreements)
      .map(obj)
      .map((d, i) => ({ id: `d${i}`, topic: str(d.topic), a: str(d.a), b: str(d.b), resolution: str(d.resolution) }))
      .filter((d) => d.topic || d.a || d.b),
    claimsChecked: arr(v.claimsChecked)
      .map(obj)
      .map((c, i) => ({ id: `k${i}`, claim: str(c.claim), status: str(c.status).toLowerCase(), source: str(c.source) }))
      .filter((c) => c.claim),
    swot: readSwot(v.swot ?? v.SWOT),
    sources: urls(v.sources),
  };
}

function readSwot(raw: unknown): Verdict['swot'] {
  const o = obj(raw);
  const list = (...keys: string[]) =>
    keys
      .map((k) => o[k] ?? o[k.toLowerCase()] ?? o[k[0]!.toUpperCase() + k.slice(1)])
      .flatMap((x) => (Array.isArray(x) ? x : typeof x === 'string' ? [x] : []))
      .map((x) => (typeof x === 'string' ? x.trim() : str(obj(x).text ?? obj(x).point ?? obj(x).note)))
      .filter(Boolean);
  const swot = {
    strengths: list('strengths', 'S'),
    weaknesses: list('weaknesses', 'W'),
    opportunities: list('opportunities', 'O'),
    threats: list('threats', 'T'),
  };
  return Object.values(swot).some((x) => x.length) ? swot : null;
}

const SWOT_CELLS = [
  { key: 'strengths', label: 'Strengths', cls: 'border-qa/30 bg-qa-soft', head: 'text-qa' },
  { key: 'weaknesses', label: 'Weaknesses', cls: 'border-research/30 bg-research-soft', head: 'text-research' },
  { key: 'opportunities', label: 'Opportunities', cls: 'border-plan/30 bg-plan-soft', head: 'text-plan' },
  { key: 'threats', label: 'Threats', cls: 'border-dev/30 bg-dev-soft', head: 'text-dev' },
] as const;

function SwotCard({ swot }: { swot: NonNullable<Verdict['swot']> }) {
  return (
    <Panel>
      <PanelHeader divider title="SWOT" sub="from both analysts, reconciled" />
      <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2">
        {SWOT_CELLS.map((c) => (
          <div key={c.key} className={cx('flex flex-col gap-2 rounded-xl border p-3', c.cls)}>
            <div className={cx('text-sm font-semibold', c.head)}>
              {c.label} <span className="font-mono text-xs opacity-70">{swot[c.key].length}</span>
            </div>
            {swot[c.key].length ? (
              <ul className="m-0 flex list-disc flex-col gap-1.5 pl-4 text-sm leading-[18px] text-ink">
                {swot[c.key].map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            ) : (
              <div className="text-sm text-ink-3">None listed</div>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}

const fmtScore = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const fmtDate = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const host = (u: string) => {
  try {
    return new URL(u).host.replace(/^www\./, '');
  } catch {
    return u;
  }
};
const isUrl = (u: string) => /^https?:\/\//i.test(u);

function modelLabel(models: ModelInfo[], step: Step | undefined): string {
  if (!step) return '';
  const id = step.session?.model;
  if (!id) return step.estimate.modelLabel;
  return models.find((m) => m.id === id || m.cliAlias === id)?.label ?? id;
}

// ---------- screen ----------

export function ResearchGate() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { app } = useApp(appId);

  const { data: view, isLoading } = useQuery({
    ...trpc.pipeline.view.queryOptions({ appId }),
    refetchInterval: (q) => (q.state.data?.phases.find((p) => p.id === 'P2')?.status === 'running' ? 4000 : 15_000),
  });
  const { data: tree } = useQuery({ ...trpc.docs.tree.queryOptions({ appId }), refetchInterval: 15_000 });
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());

  const [comment, setComment] = useState('');
  const [commentError, setCommentError] = useState(false);
  const [stopOpen, setStopOpen] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.docs.pathKey() });
  };

  const decide = useMutation(
    trpc.pipeline.decide.mutationOptions({
      onSuccess: (_r, input) => {
        refresh();
        if (input.decision === 'approved') {
          toast.success('G2 approved: Plan is starting from this verdict');
          void navigate({ to: '/apps/$appId', params: { appId } });
        } else {
          toast('G2 rejected: the analysts start again from your note');
          setComment('');
        }
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const retry = useMutation(
    trpc.pipeline.start.mutationOptions({
      onSuccess: () => {
        refresh();
        toast('Retrying the Research steps that did not finish');
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const stopAll = useMutation(trpc.sessions.stopAll.mutationOptions());
  const setStatus = useMutation(trpc.apps.setStatus.mutationOptions());
  const stopApp = async () => {
    try {
      const n = await stopAll.mutateAsync({ appId });
      await setStatus.mutateAsync({ id: appId, status: 'stopped' });
      void qc.invalidateQueries({ queryKey: trpc.apps.pathKey() });
      void qc.invalidateQueries({ queryKey: trpc.sessions.pathKey() });
      refresh();
      toast(`${name} stopped${n ? ` · ${n} session${n === 1 ? '' : 's'} ended` : ''}`);
      setStopOpen(false);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const name = view?.app.name ?? app?.name ?? 'this app';
  const p2 = view?.phases.find((p) => p.id === 'P2');
  const verdict = readVerdict(view?.verdict);
  const files = (tree?.files ?? []).filter((f) => !f.dir && f.path.startsWith(RESEARCH_DIR));
  const stepOf = (role: string) => p2?.steps.find((s) => s.role === role);
  const atGate = p2?.status === 'gate';
  const busy = decide.isPending;

  const reject = () => {
    if (!comment.trim()) {
      setCommentError(true);
      commentRef.current?.focus();
      commentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    decide.mutate({ appId, phase: 'P2', decision: 'rejected', comment: comment.trim() });
  };
  const approve = () => decide.mutate({ appId, phase: 'P2', decision: 'approved', comment: comment.trim() || null });

  if (isLoading) return <div className="py-10 text-center text-sm text-ink-3">Loading the research gate…</div>;
  if (!view || !p2) return <Empty title="App not found" body="This app is not in Shipwright any more." />;

  const verdictMd = files.find((f) => f.path === `${RESEARCH_DIR}verdict.md`);

  return (
    <div className="flex w-full flex-col gap-6">
      {/* The gate and its decision buttons stay pinned under the top bar while the evidence scrolls. */}
      <StickyHeader className="pb-4">
        <GateBanner
          appId={appId}
          name={name}
          phase={p2}
          fileCount={files.length}
          models={models}
          appStopped={(view.app.status ?? app?.status) === 'stopped'}
          busy={busy}
          retrying={retry.isPending}
          onStop={() => setStopOpen(true)}
          onReject={reject}
          onApprove={approve}
          onRetry={() => retry.mutate({ appId, phase: 'P2' })}
        />
      </StickyHeader>

      <div className="flex w-full flex-col gap-6 xl:flex-row xl:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          {verdict ? (
            <>
              {(verdict.score !== null || verdict.verdict || verdict.summary || verdict.criteria.length > 0) && (
                <VerdictCard verdict={verdict} reconcile={stepOf('reconcile')} models={models} />
              )}
              {verdict.swot && <SwotCard swot={verdict.swot} />}
              {verdict.market.length > 0 && <MarketCard market={verdict.market} />}
              {verdict.competitors.length > 0 && <CompetitorCard competitors={verdict.competitors} />}
              {verdict.score === null &&
                !verdict.swot &&
                !verdict.summary &&
                !verdict.criteria.length &&
                !verdict.market.length &&
                !verdict.competitors.length && (
                  <Panel>
                    <Empty
                      title="verdict.json has no fields this screen can show"
                      body="Open verdict.md in Documents for the reconciled research."
                      action={verdictMd && <DocLink appId={appId} path={verdictMd.path} label="Open verdict.md" />}
                    />
                  </Panel>
                )}
            </>
          ) : (
            <Panel>
              <Empty
                title="The reconcile step has not written verdict.json yet"
                body={
                  p2.status === 'running'
                    ? 'It is written when Reconcile finishes, after both analysts are done.'
                    : 'The score, market size and competitor matrix appear here once docs/02-research/verdict.json exists.'
                }
                action={
                  verdictMd ? (
                    <DocLink appId={appId} path={verdictMd.path} label="Open verdict.md in Documents" />
                  ) : undefined
                }
              />
            </Panel>
          )}
        </div>

        <div className="flex w-full shrink-0 flex-col gap-4 xl:w-[340px]">
          {verdict && verdict.disagreements.length > 0 && (
            <DisagreementsCard
              verdict={verdict}
              modelA={modelLabel(models, stepOf('analyst-a'))}
              modelB={modelLabel(models, stepOf('analyst-b'))}
            />
          )}
          <FilesCard appId={appId} files={files} score={verdict?.score ?? null} />
          {verdict && verdict.claimsChecked.length > 0 && <ClaimsCard claims={verdict.claimsChecked} />}
          {verdict && verdict.sources.length > 0 && <SourcesCard sources={verdict.sources} />}
          <Panel className="flex flex-col gap-2.5 p-4">
            <h3 className="m-0 text-base font-semibold text-ink">Comment for the next attempt</h3>
            <textarea
              ref={commentRef}
              value={comment}
              onChange={(e) => {
                setComment(e.target.value);
                if (e.target.value.trim()) setCommentError(false);
              }}
              disabled={!atGate || busy}
              maxLength={4000}
              placeholder={`e.g. Re-check the ${verdict?.competitors[0]?.app ?? 'competitor'} numbers against the EU store too.`}
              className={cx(
                'h-24 w-full resize-y rounded-lg border bg-bg p-2.5 text-sm leading-[17px] text-ink outline-none placeholder:text-ink-3 focus:border-plan disabled:cursor-not-allowed disabled:opacity-60',
                commentError ? 'border-dev' : 'border-border-strong',
              )}
            />
            {commentError ? (
              <div className="text-xs text-dev">Say what to change: the analysts start again from your note.</div>
            ) : (
              <div className="text-xs text-ink-3">
                Only needed to reject. Approving sends the verdict to the PM for Plan.
              </div>
            )}
          </Panel>
        </div>
      </div>

      <Modal
        open={stopOpen}
        onClose={() => setStopOpen(false)}
        width={460}
        title={`Stop ${name}?`}
        sub="Every live session of this app ends now and the app is marked stopped."
        footer={
          <>
            <span className="text-xs text-ink-3">Work done so far stays in the app folder.</span>
            <div className="ml-auto flex gap-2">
              <Button onClick={() => setStopOpen(false)}>Cancel</Button>
              <Button
                kind="danger"
                className="text-dev"
                disabled={stopAll.isPending || setStatus.isPending}
                onClick={() => void stopApp()}
              >
                Stop app
              </Button>
            </div>
          </>
        }
      >
        <p className="m-0 text-sm text-ink-2">
          The G2 gate keeps its state: you can still approve or reject it later, and a stopped app can be made active
          again from Home.
        </p>
      </Modal>
    </div>
  );
}

// ---------- gate banner ----------

function GateBanner({
  appId,
  name,
  phase,
  fileCount,
  models,
  appStopped,
  busy,
  retrying,
  onStop,
  onReject,
  onApprove,
  onRetry,
}: {
  appId: string;
  name: string;
  phase: Phase;
  fileCount: number;
  models: ModelInfo[];
  appStopped: boolean;
  busy: boolean;
  retrying: boolean;
  onStop: () => void;
  onReject: () => void;
  onApprove: () => void;
  onRetry: () => void;
}) {
  const s = phase.status;
  const files = `${fileCount} file${fileCount === 1 ? '' : 's'} in ${RESEARCH_DIR}`;
  const attemptNote =
    phase.attempt > 1 && phase.comment ? (
      <div className="mt-1 text-sm text-ink-2">
        Attempt {phase.attempt}, from your note: <span className="italic text-ink">“{phase.comment}”</span>
      </div>
    ) : null;

  let title: string;
  let desc: ReactNode;
  let border = 'border-border';
  let tile = 'bg-research-soft text-research';
  if (s === 'gate') {
    title = `Go or no-go for ${name}`;
    desc = `You're approving ${files}. Reject with a comment and the analysts start again from your note. Every number has a source URL or an estimate label.`;
    border = 'border-research';
  } else if (s === 'running') {
    title = `Research is running for ${name}`;
    desc =
      'Analyst A and B research on their own, then Reconcile writes the verdict. The gate opens when all three are done.';
    tile = 'bg-plan-soft text-plan';
  } else if (s === 'blocked') {
    title = `Research stopped for ${name}`;
    desc = 'A step failed or was stopped. Finished steps are kept: retrying runs only the ones that did not finish.';
    border = 'border-dev/50';
    tile = 'bg-dev-soft text-dev';
  } else if (s === 'approved' || s === 'rejected') {
    const d = phase.decision;
    title = s === 'approved' ? `G2 approved for ${name}` : `G2 rejected for ${name}`;
    desc = (
      <>
        {d
          ? `${s === 'approved' ? 'Approved' : 'Rejected'} ${fmtDate(d.at)}`
          : s === 'approved'
            ? 'Approved'
            : 'Rejected'}
        {d?.commit && <span className="font-mono"> · {d.commit.slice(0, 7)}</span>}
        {d?.comment && (
          <>
            {' · '}
            <span className="italic text-ink">“{d.comment}”</span>
          </>
        )}
        {s === 'approved' && '. Plan starts from this verdict.'}
      </>
    );
    border = s === 'approved' ? 'border-qa/50' : 'border-dev/50';
    tile = s === 'approved' ? 'bg-qa-soft text-qa' : 'bg-dev-soft text-dev';
  } else if (s === 'skipped') {
    title = `Research is off for ${name}`;
    desc =
      'Discovery is off, so Plan starts from the intake alone. Turn Discovery on in the Pipeline to run Research and use this gate.';
    tile = 'bg-sunken text-ink-3';
  } else {
    title = `Research has not started for ${name}`;
    desc =
      'Start Research from the Pipeline: two analysts work on their own, then a reconcile step writes the verdict you approve here.';
    tile = 'bg-sunken text-ink-3';
  }

  const pipelineLink = (
    <Link
      to="/apps/$appId"
      params={{ appId }}
      className={linkBtn(s === 'idle' || s === 'skipped' ? 'primary' : 'secondary', 'md')}
    >
      Open pipeline <ArrowRight size={14} />
    </Link>
  );

  return (
    <div className={cx('flex w-full flex-col gap-3 rounded-xl border bg-surface px-5 py-4', border)}>
      <div className="flex w-full flex-wrap items-center gap-4">
        <div
          className={cx(
            'flex size-10 shrink-0 items-center justify-center rounded-xl font-mono text-md font-semibold',
            tile,
          )}
        >
          G2
        </div>
        <div className="flex min-w-[260px] flex-1 flex-col gap-[3px]">
          <h1 className="m-0 text-[17px] font-semibold tracking-[-0.2px] text-ink">{title}</h1>
          <div className="text-sm text-ink-2">{desc}</div>
          {attemptNote}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="md"
            kind="danger"
            className="text-dev"
            disabled={appStopped}
            onClick={onStop}
            title={appStopped ? 'This app is already stopped' : undefined}
          >
            {appStopped ? 'App stopped' : 'Stop app'}
          </Button>
          {(s === 'approved' || s === 'idle' || s === 'skipped') && pipelineLink}
          {s === 'blocked' && (
            <Button size="md" disabled={retrying} onClick={onRetry}>
              <RotateCcw size={14} /> Retry failed steps
            </Button>
          )}
          {(s === 'gate' || s === 'running' || s === 'blocked' || s === 'rejected') && (
            <>
              <Button
                size="md"
                disabled={!(s === 'gate') || busy}
                onClick={onReject}
                title={s === 'gate' ? undefined : 'The gate opens when Research is done'}
              >
                Reject with comments
              </Button>
              <Button
                size="md"
                kind="primary"
                disabled={!(s === 'gate') || busy}
                onClick={onApprove}
                title={s === 'gate' ? undefined : 'The gate opens when Research is done'}
              >
                <Check size={14} /> Approve: Go
              </Button>
            </>
          )}
        </div>
      </div>
      {(s === 'running' || s === 'blocked') && <StepList phase={phase} models={models} />}
    </div>
  );
}

function StepList({ phase, models }: { phase: Phase; models: ModelInfo[] }) {
  const ended = (role: string) => phase.steps.find((x) => x.role === role)?.session?.state === 'ended';
  return (
    <div className="grid grid-cols-1 gap-2 border-t border-border pt-3 md:grid-cols-3">
      {phase.steps.map((st) => {
        const waitingOn = st.after.filter((r) => !ended(r));
        return (
          <div key={st.role} className="flex min-w-0 items-center gap-2.5 rounded-lg bg-bg px-3 py-2">
            <Avatar team={st.team} size={24} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-medium text-ink">{st.label}</span>
                {st.session ? (
                  <StatePill state={st.session.state} />
                ) : (
                  <Tag tone="outline">{waitingOn.length ? 'Waiting' : 'Starting'}</Tag>
                )}
              </div>
              <div className="truncate text-2xs text-ink-3">
                {modelLabel(models, st)}
                {st.session
                  ? ` · active ${fmtAgo(st.session.lastEventAt)} ago${st.handoffs ? ` · ${st.handoffs} handoff${st.handoffs === 1 ? '' : 's'}` : ''}`
                  : waitingOn.length
                    ? ` · after ${waitingOn.join(', ')}`
                    : ''}
              </div>
            </div>
            {st.session && (
              <Link
                to="/agents/sessions"
                search={{ id: st.session.id }}
                className="shrink-0 text-xs font-medium text-plan hover:underline"
              >
                Session
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------- main column ----------

const VERDICT_PILL: Record<'go' | 'narrow' | 'no-go', { tone: 'qa' | 'dev'; label: string }> = {
  go: { tone: 'qa', label: 'Go' },
  narrow: { tone: 'qa', label: 'Go, narrower audience' },
  'no-go': { tone: 'dev', label: 'No-go' },
};

function VerdictCard({
  verdict,
  reconcile,
  models,
}: {
  verdict: Verdict;
  reconcile: Step | undefined;
  models: ModelInfo[];
}) {
  const pill = verdict.verdict ? VERDICT_PILL[verdict.verdict] : null;
  const by = ['Reconcile', modelLabel(models, reconcile), reconcile?.estimate.effort].filter(Boolean).join(' · ');
  const hasRight = verdict.summary || verdict.criteria.length > 0;
  return (
    <Panel className="flex w-full flex-col gap-5 p-5 md:flex-row md:gap-7">
      <div className="flex shrink-0 flex-col items-start gap-1 md:w-[170px]">
        <div className="text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">Reconciled verdict</div>
        {verdict.score !== null && (
          <div className="flex items-end gap-1">
            <span className="text-[44px] font-semibold leading-none tracking-[-1.5px] text-ink tabular-nums">
              {fmtScore(verdict.score)}
            </span>
            <span className="pb-0.5 text-base text-ink-3">/ 10</span>
          </div>
        )}
        {pill && (
          <Tag tone={pill.tone} className="mt-1">
            {pill.label}
          </Tag>
        )}
        {verdict.audience && verdict.verdict !== 'no-go' && (
          <div className="text-xs leading-[15px] text-ink-2">For {verdict.audience}</div>
        )}
        <div className="text-xs text-ink-3">{by}</div>
      </div>
      {hasRight && (
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {verdict.summary && <p className="m-0 text-md leading-5 text-ink">{verdict.summary}</p>}
          {verdict.criteria.length > 0 && (
            <div className="flex w-full flex-col gap-[7px]">
              {verdict.criteria.map((c) => (
                <div key={c.name} className="flex w-full items-center gap-3">
                  <div className="w-[130px] shrink-0 truncate text-sm text-ink-2" title={c.name}>
                    {c.name}
                  </div>
                  <div className="h-1.5 min-w-[60px] flex-1 overflow-hidden rounded-[3px] bg-sunken">
                    {c.score !== null && (
                      <div
                        className={cx('h-full rounded-[3px]', c.score <= 5 ? 'bg-research' : 'bg-ink')}
                        style={{ width: `${Math.max(0, Math.min(10, c.score)) * 10}%` }}
                      />
                    )}
                  </div>
                  <div className="w-4 shrink-0 text-right font-mono text-xs text-ink">
                    {c.score === null ? '—' : fmtScore(c.score)}
                  </div>
                  <div className="w-[140px] shrink-0 truncate text-xs text-ink-3 2xl:w-[220px]" title={c.note}>
                    {c.note}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

const MARKET_KEY = { tam: 'TAM', sam: 'SAM', som: 'SOM (3 yr)' } as const;

function MarketCard({ market }: { market: Verdict['market'] }) {
  return (
    <Panel className="w-full">
      <PanelHeader
        title="Market size"
        count="02-research/verdict.json"
        actions={<span className="text-xs text-ink-3">Method shown per row</span>}
        divider
      />
      <div
        className={cx(
          'grid grid-cols-1',
          market.length === 3 ? 'md:grid-cols-3' : market.length === 2 ? 'md:grid-cols-2' : '',
        )}
      >
        {market.map(({ key, cell }, i) => (
          <div
            key={key}
            className={cx(
              'flex min-w-0 flex-col items-start gap-1.5 p-[18px]',
              i > 0 && 'border-t border-border md:border-t-0 md:border-l',
            )}
          >
            <div className="text-xs font-semibold text-ink-3">{MARKET_KEY[key]}</div>
            {cell.value && <div className="text-[24px] font-semibold tracking-[-0.5px] text-ink">{cell.value}</div>}
            {cell.basis && <div className="text-sm leading-[17px] text-ink-2">{cell.basis}</div>}
            <div className="flex flex-wrap items-center gap-3">
              {cell.sources.length > 0 && <SourcesLink sources={cell.sources} />}
              {(cell.estimate || cell.sources.length === 0) && (
                <span className="inline-flex items-center gap-[5px] text-xs font-medium text-research">
                  <TriangleAlert size={12} /> estimate
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}

/** "N sources": opens the first source; hovering or focusing shows them all. */
function SourcesLink({ sources }: { sources: string[] }) {
  const first = sources.find(isUrl);
  const label = `${sources.length} source${sources.length === 1 ? '' : 's'}`;
  return (
    <span className="group relative inline-flex">
      {first ? (
        <a
          href={first}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-[5px] text-xs font-medium text-plan hover:underline"
        >
          <Link2 size={12} /> {label}
        </a>
      ) : (
        <button type="button" className="inline-flex items-center gap-[5px] text-xs font-medium text-plan">
          <Link2 size={12} /> {label}
        </button>
      )}
      <span className="invisible absolute top-full left-0 z-20 pt-1.5 opacity-0 transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">
        <span className="flex w-[280px] flex-col gap-1 rounded-lg border border-border bg-surface p-2 shadow-lg">
          {sources.map((u) =>
            isUrl(u) ? (
              <a
                key={u}
                href={u}
                target="_blank"
                rel="noreferrer"
                title={u}
                className="flex items-center gap-1.5 truncate rounded-md px-1.5 py-1 text-xs text-ink hover:bg-sunken"
              >
                <ExternalLink size={11} className="shrink-0 text-ink-3" />
                <span className="truncate">{host(u)}</span>
              </a>
            ) : (
              <span key={u} className="truncate px-1.5 py-1 text-xs text-ink-2" title={u}>
                {u}
              </span>
            ),
          )}
        </span>
      </span>
    </span>
  );
}

function CompetitorCard({ competitors }: { competitors: Competitor[] }) {
  return (
    <Panel className="w-full">
      <PanelHeader
        title="Competitor matrix"
        count="02-research/verdict.json"
        actions={<Tag>{`${competitors.length} app${competitors.length === 1 ? '' : 's'}`}</Tag>}
        divider
      />
      <div className="overflow-x-auto">
        <div className="min-w-[620px]">
          <div className="flex items-start gap-4 border-b border-border bg-bg px-[18px] py-2 text-xs font-medium text-ink-3">
            <div className="w-[150px] shrink-0">App</div>
            <div className="w-[110px] shrink-0">Price</div>
            <div className="w-16 shrink-0">Rating</div>
            <div className="w-[72px] shrink-0">Reviews</div>
            <div className="min-w-0 flex-1">Gap from 1–2★ reviews</div>
          </div>
          {competitors.map((c) => (
            <div
              key={c.id}
              className="flex items-center gap-4 border-b border-border px-[18px] py-[11px] last:border-b-0"
            >
              <div className="w-[150px] shrink-0 truncate text-sm font-semibold text-ink" title={c.app}>
                {c.app}
              </div>
              <div className="w-[110px] shrink-0 text-sm text-ink">{c.price || '—'}</div>
              <div className="w-16 shrink-0 font-mono text-xs text-ink">{c.rating || '—'}</div>
              <div className="w-[72px] shrink-0 font-mono text-xs text-ink">{c.reviews || '—'}</div>
              <div className="min-w-0 flex-1 text-sm text-ink-2">{c.gap || '—'}</div>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}

// ---------- right rail ----------

function DisagreementsCard({ verdict, modelA, modelB }: { verdict: Verdict; modelA: string; modelB: string }) {
  const n = verdict.disagreements.length;
  const total = verdict.criteria.length + verdict.claimsChecked.length;
  return (
    <Panel className="w-full">
      <PanelHeader
        title={
          <span className="flex items-center gap-2">
            <Avatar team="product" size={28} /> Where analysts disagree
          </span>
        }
        actions={<Tag tone="research">{total > 0 ? `${n} of ${total}` : String(n)}</Tag>}
        divider
      />
      {verdict.disagreements.map((d) => (
        <div key={d.id} className="flex flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0">
          {d.topic && <div className="text-md font-semibold text-ink">{d.topic}</div>}
          <div className="flex w-full items-stretch gap-2">
            {[
              { who: 'A', claim: d.a, model: modelA },
              { who: 'B', claim: d.b, model: modelB },
            ].map((x) => (
              <div key={x.who} className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg bg-bg px-[9px] py-[7px]">
                <div className="text-sm font-medium text-ink">
                  {x.who}: {x.claim || '—'}
                </div>
                {x.model && <div className="text-2xs text-ink-3">{x.model}</div>}
              </div>
            ))}
          </div>
          {d.resolution && <div className="text-sm leading-[17px] text-ink-2">{d.resolution}</div>}
        </div>
      ))}
    </Panel>
  );
}

type TreeFile = { path: string; status: string | null; edited: boolean; size: number };

function FilesCard({ appId, files, score }: { appId: string; files: TreeFile[]; score: number | null }) {
  const note = (f: TreeFile) => {
    const base = f.path.slice(RESEARCH_DIR.length);
    if (score !== null && /^verdict\.(md|json)$/.test(base)) return `${fmtScore(score)} / 10`;
    if (f.edited) return 'edited';
    if (f.status) return f.status;
    return f.size >= 1024 ? `${Math.round(f.size / 1024)} KB` : `${f.size} B`;
  };
  return (
    <Panel className="flex w-full flex-col gap-2 px-4 py-3">
      <h3 className="m-0 text-base font-semibold text-ink">Files in this gate</h3>
      {files.length === 0 ? (
        <div className="text-xs text-ink-3">Nothing in {RESEARCH_DIR} yet.</div>
      ) : (
        files.map((f) => (
          <Link
            key={f.path}
            to="/apps/$appId/docs"
            params={{ appId }}
            search={{ file: f.path }}
            className="group flex w-full items-center gap-2"
            title={`Open ${f.path} in Documents`}
          >
            <FileText size={13} className="shrink-0 text-ink-3" />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink group-hover:text-plan group-hover:underline">
              {f.path.slice(RESEARCH_DIR.length)}
            </span>
            <span className={cx('shrink-0 text-xs', f.edited ? 'text-research' : 'text-ink-3')}>{note(f)}</span>
          </Link>
        ))
      )}
    </Panel>
  );
}

const CLAIM_TONE: Record<string, 'qa' | 'research' | 'dev'> = {
  verified: 'qa',
  unverified: 'research',
  contradicted: 'dev',
};

function ClaimsCard({ claims }: { claims: Claim[] }) {
  return (
    <Panel className="w-full">
      <PanelHeader title="Claims checked" count={claims.length} divider />
      {claims.map((c) => (
        <div key={c.id} className="flex flex-col gap-1.5 border-b border-border px-4 py-2.5 last:border-b-0">
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1 text-sm text-ink">{c.claim}</span>
            {c.status && (
              <Pill tone={CLAIM_TONE[c.status] ?? 'neutral'}>{c.status[0]?.toUpperCase() + c.status.slice(1)}</Pill>
            )}
          </div>
          {c.source &&
            (isUrl(c.source) ? (
              <a
                href={c.source}
                target="_blank"
                rel="noreferrer"
                title={c.source}
                className="inline-flex items-center gap-1 truncate text-xs text-plan hover:underline"
              >
                <Link2 size={11} className="shrink-0" /> <span className="truncate">{host(c.source)}</span>
              </a>
            ) : (
              <span className="truncate text-xs text-ink-3">{c.source}</span>
            ))}
        </div>
      ))}
    </Panel>
  );
}

function SourcesCard({ sources }: { sources: string[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? sources : sources.slice(0, 6);
  return (
    <Panel className="flex w-full flex-col gap-1.5 px-4 py-3">
      <div className="flex items-center gap-2">
        <h3 className="m-0 text-base font-semibold text-ink">Sources</h3>
        <span className="font-mono text-xs text-ink-3">{sources.length}</span>
      </div>
      {shown.map((u) =>
        isUrl(u) ? (
          <a
            key={u}
            href={u}
            target="_blank"
            rel="noreferrer"
            title={u}
            className="flex items-center gap-1.5 truncate text-xs text-ink hover:text-plan hover:underline"
          >
            <ExternalLink size={11} className="shrink-0 text-ink-3" />
            <span className="truncate">{host(u)}</span>
          </a>
        ) : (
          <span key={u} className="truncate text-xs text-ink-2" title={u}>
            {u}
          </span>
        ),
      )}
      {sources.length > 6 && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="self-start text-xs font-medium text-plan hover:underline"
        >
          {all ? 'Show fewer' : `Show all ${sources.length}`}
        </button>
      )}
    </Panel>
  );
}

function DocLink({ appId, path, label }: { appId: string; path: string; label: string }) {
  return (
    <Link to="/apps/$appId/docs" params={{ appId }} search={{ file: path }} className={linkBtn('secondary', 'sm')}>
      <FileText size={13} /> {label}
    </Link>
  );
}
