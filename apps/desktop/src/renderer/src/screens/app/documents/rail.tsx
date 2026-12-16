import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { ArrowRight, Check, CircleCheck, CircleDashed, History, Stamp } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button, Panel, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { type AppRouter, useTRPC } from '../../../lib/trpc';
import { NameSuggestion } from '../publish/Naming';

type Out = inferRouterOutputs<AppRouter>;
export type PipelineView = Out['pipeline']['view'];
export type Phase = PipelineView['phases'][number];
export type Decision = NonNullable<Phase['decision']>;
export type DocHistory = NonNullable<Out['docs']['read']>['history'];
export type RoleInfo = { role: string; label: string; team: string };

export const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
export const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const short = (hash: string | null | undefined) => (hash ? hash.slice(0, 7) : null);
const kTrim = (n: number) => `${Number((n / 1000).toFixed(1))}k`;

// ---------- G3 ----------

const STATUS_NOTE: Record<string, (p: Phase) => string> = {
  idle: () =>
    'Plan has not started yet. The PM, architect and QA write the PRD, architecture and test plan into this folder; you sign them off at G3.',
  skipped: () => 'Plan was skipped for this app.',
  running: (p) =>
    `Plan is running${p.attempt > 1 ? ` (attempt ${p.attempt})` : ''}. The PM, architect and QA are writing these files; you sign them off at G3 when they finish.`,
  blocked: () =>
    'Plan is blocked: a step failed or was stopped. Start it again from the Pipeline; only the failed steps re-run.',
  rejected: () => 'You sent the plan back. It runs again with your note.',
};

export function G3Card({
  appId,
  phase,
  signed,
  history,
  fileEdited,
  editedCount,
  dirty,
}: {
  appId: string;
  phase: Phase | undefined;
  signed: Decision | null;
  history: DocHistory;
  fileEdited: boolean;
  editedCount: number;
  dirty: boolean;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  const decide = useMutation(
    trpc.pipeline.decide.mutationOptions({
      onSuccess: (_r, v) => {
        void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() });
        void qc.invalidateQueries({ queryKey: trpc.docs.pathKey() });
        if (v.decision === 'approved')
          toast.success('Signed off at G3', {
            description: 'docs/ is committed. Every later agent reads this version.',
          });
        else toast('Plan sent back', { description: 'The agents start Plan again from your note.' });
        setRejecting(false);
        setComment('');
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  if (!phase) return null;
  const decision = signed ?? (phase.decision?.decision === 'approved' ? phase.decision : null);

  if (phase.status === 'gate')
    return (
      <Panel className="flex flex-col gap-2.5 p-4">
        <div className="flex items-center gap-2">
          <Stamp size={16} className="text-research" />
          <h3 className="m-0 text-base font-semibold text-ink">Sign off at G3</h3>
          {phase.attempt > 1 && <Tag tone="outline">attempt {phase.attempt}</Tag>}
        </div>
        <p className="m-0 text-sm leading-[17px] text-ink-2">
          The PM, architect and QA finished the plan. Read it, fix what is wrong, then sign. Every later agent reads
          this version.
        </p>
        <NameSuggestion appId={appId} />
        {editedCount > 0 && (
          <p className="m-0 text-xs leading-4 text-plan">
            You changed {editedCount} {editedCount === 1 ? 'file' : 'files'}; your edits go into the sign-off commit.
          </p>
        )}
        {rejecting ? (
          <div className="flex flex-col gap-2">
            <textarea
              // biome-ignore lint/a11y/noAutofocus: the box opens on the user's click
              autoFocus
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={4}
              maxLength={4000}
              placeholder="What should change? The agents start Plan again from your note."
              className="w-full resize-y rounded-lg border border-border-strong bg-surface px-2.5 py-2 text-sm leading-[17px] text-ink outline-none placeholder:text-ink-3 focus:border-plan"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                kind="danger"
                disabled={!comment.trim() || decide.isPending}
                onClick={() => decide.mutate({ appId, phase: 'P3', decision: 'rejected', comment: comment.trim() })}
              >
                Send back
              </Button>
              <Button kind="ghost" onClick={() => setRejecting(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              kind="primary"
              disabled={decide.isPending || dirty}
              title={dirty ? 'Save or cancel your edit first' : undefined}
              onClick={() => decide.mutate({ appId, phase: 'P3', decision: 'approved', comment: null })}
            >
              <Check size={14} />
              Approve
            </Button>
            <Button onClick={() => setRejecting(true)} disabled={decide.isPending}>
              Reject with comment
            </Button>
          </div>
        )}
      </Panel>
    );

  if (phase.status === 'approved' && decision)
    return (
      <Panel className="flex flex-col gap-2.5 p-4">
        <div className="flex items-center gap-2">
          <CircleCheck size={16} className="text-qa" />
          <h3 className="m-0 text-base font-semibold text-ink">Signed off at G3</h3>
        </div>
        <p className="m-0 text-sm leading-[17px] text-ink-2">
          You approved the plan on {day(decision.at)} at {hhmm(decision.at)}
          {phase.attempt > 1 ? ` after ${phase.attempt - 1} ${phase.attempt === 2 ? 'revision' : 'revisions'}` : ''}.
          Every later agent reads this version.
        </p>
        {short(decision.commit) && (
          <div className="font-mono text-xs text-ink-3">commit {short(decision.commit)} · G3 signed: Plan</div>
        )}
        {fileEdited && (
          <p className="m-0 text-xs leading-4 text-plan">
            You changed this file since the sign-off. Agents read your edit from their next session.
          </p>
        )}
        <Button className="self-start" onClick={() => setShowHistory((s) => !s)} aria-expanded={showHistory}>
          <History size={14} />
          {showHistory ? 'Hide history' : 'View history'}
        </Button>
        {showHistory && (
          <div className="flex flex-col border-t border-border pt-2">
            {history.length === 0 && <div className="text-xs text-ink-3">This file has no commits yet.</div>}
            {history.slice(0, 10).map((h) => (
              <div key={h.hash} className="flex items-baseline gap-2 py-1">
                <span className="font-mono text-2xs text-ink-3">{short(h.hash)}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-ink" title={h.subject}>
                  {h.subject}
                </span>
                {h.hash === decision.commit && <Tag tone="qa">G3</Tag>}
                <span className="shrink-0 text-2xs text-ink-3">{day(h.at)}</span>
              </div>
            ))}
          </div>
        )}
      </Panel>
    );

  return (
    <Panel className="flex flex-col gap-2.5 p-4">
      <div className="flex items-center gap-2">
        <CircleDashed size={16} className="text-ink-3" />
        <h3 className="m-0 text-base font-semibold text-ink">G3 · Plan sign-off</h3>
        <Tag tone={phase.status === 'blocked' ? 'dev' : phase.status === 'running' ? 'plan' : 'neutral'}>
          {phase.status}
        </Tag>
      </div>
      <p className="m-0 text-sm leading-[17px] text-ink-2">
        {(STATUS_NOTE[phase.status] ?? (() => `Plan is ${phase.status}.`))(phase)}
      </p>
      {phase.comment && (
        <p className="m-0 border-l-2 border-border-strong pl-2 text-xs leading-4 text-ink-2">
          Your last note: “{phase.comment}”
        </p>
      )}
      <Link
        to="/apps/$appId"
        params={{ appId }}
        className="inline-flex items-center gap-1 self-start text-sm font-medium text-plan hover:underline"
      >
        Open the Pipeline
        <ArrowRight size={13} />
      </Link>
    </Panel>
  );
}

// ---------- QA testability ----------

type SentBack = { key: string; id: string; quote: string; suggestion: string };
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

export function QaCard({
  testability,
  reportPath,
  onOpen,
}: {
  testability: unknown;
  reportPath: string | null;
  onOpen: (path: string) => void;
}) {
  const t = testability && typeof testability === 'object' ? (testability as Record<string, unknown>) : null;
  const items: SentBack[] = Array.isArray(t?.sentBack)
    ? (t.sentBack as unknown[]).map((x, n) => {
        const o = (x ?? {}) as Record<string, unknown>;
        return { key: `${n}:${str(o.id)}`, id: str(o.id), quote: str(o.quote), suggestion: str(o.suggestion) };
      })
    : [];
  const checked = typeof t?.checked === 'number' ? t.checked : null;
  const testable = typeof t?.testable === 'number' ? t.testable : null;
  return (
    <Panel>
      <header className="flex items-center justify-between gap-3 border-b border-border px-[18px] py-[14px]">
        <div className="flex min-w-0 items-center gap-2">
          <Avatar team="qa" size={28} />
          <h3 className="m-0 truncate text-base font-semibold text-ink">QA testability</h3>
        </div>
        {items.length > 0 && <Tag tone="research">{items.length} sent back</Tag>}
      </header>
      {!t && (
        <p className="m-0 px-4 py-3 text-sm leading-[17px] text-ink-3">
          QA has not read the plan yet. At the end of Plan the QA flow agent checks every acceptance criterion and sends
          back the ones it cannot test.
        </p>
      )}
      {t && items.length === 0 && (
        <p className="m-0 flex items-start gap-2 px-4 py-3 text-sm leading-[17px] text-ink-2">
          <CircleCheck size={14} className="mt-px shrink-0 text-qa" />
          {checked !== null
            ? testable === null || testable === checked
              ? `All ${checked} criteria are testable. Nothing sent back.`
              : `${testable} of ${checked} criteria are testable. Nothing sent back.`
            : 'Every criterion is testable. Nothing sent back.'}
        </p>
      )}
      {items.map((s) => (
        <div key={s.key} className="flex flex-col gap-1.5 border-b border-border px-4 py-3 last:border-b-0">
          {s.id && <div className="font-mono text-xs text-ink-3">{s.id}</div>}
          {s.quote && <div className="text-sm text-ink-3">“{s.quote.replace(/^["“]|["”]$/g, '')}”</div>}
          {s.suggestion && <div className="text-sm font-medium leading-[17px] text-ink">{s.suggestion}</div>}
        </div>
      ))}
      {t && (checked !== null || reportPath) && (
        <div className="flex items-center justify-between gap-2 border-t border-border bg-bg px-4 py-2 text-xs text-ink-3">
          <span>{checked !== null ? `${testable ?? '—'} of ${checked} testable` : ''}</span>
          {reportPath && (
            <button type="button" className="font-mono text-plan hover:underline" onClick={() => onOpen(reportPath)}>
              {reportPath.split('/').pop()}
            </button>
          )}
        </div>
      )}
    </Panel>
  );
}

// ---------- Read by ----------

export function ReadBy({
  appId,
  path,
  roleOf,
  files,
  onOpen,
}: {
  appId: string;
  path: string;
  roleOf: (role: string | null) => RoleInfo;
  files: Set<string>;
  onOpen: (path: string) => void;
}) {
  const trpc = useTRPC();
  const note = useQuery({
    ...trpc.vault.note.queryOptions({ appId, id: path }),
    retry: false,
    refetchInterval: 30_000,
  });
  const { data: overview } = useQuery({ ...trpc.memory.overview.queryOptions({ appId }), staleTime: 60_000 });
  const budget = overview?.rules.packBudget ?? 8000;

  const groups = new Map<string, { role: string; ids: string[]; wrote: boolean; latest: string; at: string }>();
  for (const r of note.data?.readBy ?? []) {
    const g = groups.get(r.role);
    if (!g)
      groups.set(r.role, { role: r.role, ids: [r.id], wrote: r.kind === 'wrote', latest: r.id, at: r.lastEventAt });
    else {
      if (!g.ids.includes(r.id)) g.ids.push(r.id);
      g.wrote ||= r.kind === 'wrote';
      if (r.lastEventAt > g.at) {
        g.at = r.lastEventAt;
        g.latest = r.id;
      }
    }
  }
  const rows = [...groups.values()].sort((a, b) => Number(b.wrote) - Number(a.wrote) || (a.at < b.at ? 1 : -1));
  const backlinks = (note.data?.backlinks ?? []).filter((b, i, all) => all.findIndex((x) => x.id === b.id) === i);

  return (
    <Panel className="flex flex-col gap-2 p-4">
      <h3 className="m-0 text-base font-semibold text-ink">Read by</h3>
      {note.isLoading && <div className="text-sm text-ink-3">Loading…</div>}
      {note.isError && (
        <div className="text-sm leading-[17px] text-ink-3">
          This file is not in the vault index. The index holds Markdown notes and code; new notes appear after the next
          re-index.
        </div>
      )}
      {note.data && rows.length === 0 && (
        <div className="text-sm leading-[17px] text-ink-3">No session has read or written this file yet.</div>
      )}
      {rows.map((g) => {
        const r = roleOf(g.role);
        return (
          <Link
            key={g.role}
            to="/agents/sessions"
            search={{ id: g.latest }}
            className="-mx-1 flex items-center gap-2 rounded-md px-1 py-0.5 hover:bg-sunken"
            title="Open the latest session"
          >
            <Avatar team={r.team} size={28} />
            <span className="min-w-0 flex-1 truncate text-sm text-ink">
              {r.label}
              {g.ids.length > 1 ? ` ×${g.ids.length}` : ''}
            </span>
            <span className={cx('shrink-0 text-xs', g.wrote ? 'text-plan' : 'text-ink-3')}>
              {g.wrote ? 'wrote' : 'read'}
            </span>
          </Link>
        );
      })}
      {note.data && (
        <div className="flex flex-col gap-1.5 border-t border-border pt-2">
          <div className="text-xs text-ink-2">
            {backlinks.length === 0
              ? 'No other note links here.'
              : `Linked from ${backlinks.length} ${backlinks.length === 1 ? 'note' : 'notes'}`}
          </div>
          {backlinks.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {backlinks.slice(0, 8).map((b) =>
                files.has(b.id) ? (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => onOpen(b.id)}
                    title={b.id}
                    className="max-w-full truncate rounded-sm bg-sunken px-1.5 py-0.5 font-mono text-2xs text-ink-2 hover:text-ink"
                  >
                    {b.id.split('/').pop()}
                  </button>
                ) : (
                  <span
                    key={b.id}
                    title={b.id}
                    className="max-w-full truncate rounded-sm bg-sunken px-1.5 py-0.5 font-mono text-2xs text-ink-3"
                  >
                    {b.id.split('/').pop()}
                  </span>
                ),
              )}
              {backlinks.length > 8 && <span className="text-2xs text-ink-3">+{backlinks.length - 8}</span>}
            </div>
          )}
        </div>
      )}
      <p className="m-0 text-xs leading-4 text-ink-3">
        Context packs stay under {kTrim(budget)} tokens. Developers get only their module's sections.
      </p>
    </Panel>
  );
}
