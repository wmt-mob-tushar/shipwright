import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bug, Check, FileText, GitMerge, ListChecks, ShieldCheck, Smartphone } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import {
  deviceRunCounts,
  isOpenBug,
  modulesOf,
  type Phase,
  runText,
  type Step,
  securityCounts,
  stepState,
} from './model';

type DocFile = { path: string; dir: boolean; status: string | null };

const docLink =
  'inline-flex min-w-0 items-center gap-1 text-xs font-medium text-ink-2 underline-offset-2 hover:text-ink hover:underline';

/**
 * G5 sign-off on the Pipeline: what was built (modules merged), whether it passed (checks), whether it is safe
 * (scans and the security review), whether it works on a device (device QA: saved flows + agent), and the bugs still open.
 */
export function G5Card({
  appId,
  name,
  phase,
  files,
  focus,
  onLog,
}: {
  appId: string;
  name: string;
  phase: Phase;
  files: DocFile[];
  /** Scroll to the card when it mounts (a G5 notification or the Needs-you link). */
  focus: boolean;
  onLog: (step: Step) => void;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState('');

  useEffect(() => {
    if (!focus) return;
    const t = setTimeout(() => ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 150);
    return () => clearTimeout(t);
  }, [focus]);

  const security = useQuery(trpc.docs.read.queryOptions({ appId, path: 'docs/09-security.md' }));
  const device = useQuery(trpc.docs.read.queryOptions({ appId, path: 'docs/07-tests/device-run.md' }));
  const bugFiles = files.filter(isOpenBug);
  const bugs = useQueries({
    queries: bugFiles.slice(0, 12).map((f) => trpc.docs.read.queryOptions({ appId, path: f.path })),
  });

  const decide = useMutation(
    trpc.pipeline.decide.mutationOptions({
      onSuccess: (_r, v) => {
        for (const k of [trpc.pipeline.pathKey(), trpc.needs.pathKey(), trpc.docs.pathKey()])
          void qc.invalidateQueries({ queryKey: k });
        if (v.decision === 'approved') toast.success(`G5 approved: ${name} is built and tested`);
        else toast('Build sent back', { description: 'The agents start Build again from your note.' });
        setRejecting(false);
        setComment('');
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const byId = (id: string) => phase.steps.find((s) => s.id === id);
  const lanes = new Map(phase.lanes.map((l) => [l.module, l]));
  const mods = modulesOf(phase);
  const merged = mods.filter((m) => lanes.get(m)?.merged);
  const checks = phase.steps.filter((s) => s.id.startsWith('check:'));
  const passed = checks.filter((s) => s.run?.status === 'passed' || !!lanes.get(s.module ?? '')?.merged).length;
  const skipped = checks.filter((s) => s.run?.status === 'skipped');
  const strikes = phase.lanes.reduce((n, l) => n + (l.module === 'foundation' ? 0 : l.strikes), 0);
  const scans = ['scan:secrets', 'scan:deps'].map(byId).filter((s): s is Step => !!s);
  const sec = byId('security');
  const qa = byId('qa-device');
  const secCounts = security.data ? securityCounts(security.data.body) : null;
  const runCounts = device.data ? deviceRunCounts(device.data.body) : null;

  return (
    <section
      ref={ref}
      id="g5"
      data-testid="g5-card"
      className="flex scroll-mt-40 flex-col gap-3.5 rounded-xl border border-research bg-surface px-4 py-3.5"
    >
      <div className="flex flex-wrap items-center gap-3.5">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-research-soft font-mono text-md font-semibold text-research">
          G5
        </div>
        <div className="flex min-w-[240px] flex-1 flex-col gap-[3px]">
          <h3 className="m-0 text-[15px] font-semibold tracking-[-0.1px] text-ink">Sign off the build of {name}</h3>
          <p className="m-0 text-sm leading-[17px] text-ink-2">
            Every module is merged into main and checked. Approve to finish; request changes with a comment and Build
            runs again from your note.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 2xl:grid-cols-4">
        <Fact
          icon={<GitMerge size={14} className="text-qa" />}
          label="Modules merged"
          value={`${merged.length} of ${mods.length}`}
          tone={merged.length === mods.length ? 'qa' : 'dev'}
        >
          <div className="flex flex-wrap gap-1">
            {mods.map((m) => (
              <span
                key={m}
                title={lanes.get(m)?.merged ? `merged · ${lanes.get(m)?.merged}` : 'not merged'}
                className={cx(
                  'rounded-sm px-1.5 py-px font-mono text-2xs',
                  lanes.get(m)?.merged ? 'bg-qa-soft text-qa' : 'bg-dev-soft text-dev',
                )}
              >
                {m}
              </span>
            ))}
          </div>
        </Fact>
        <Fact
          icon={<ListChecks size={14} className="text-qa" />}
          label="Checks"
          value={`${passed} of ${checks.length} passed`}
          tone={passed + skipped.length === checks.length ? 'qa' : 'dev'}
        >
          <span className="text-xs text-ink-3">
            {skipped.length
              ? `${skipped.length} skipped: ${skipped[0]?.run?.reason ?? 'tool not installed'}`
              : 'Format, analyze and tests on the foundation and every module'}
            {strikes > 0 && ` · ${strikes} strike${strikes === 1 ? '' : 's'} fixed on the way`}
          </span>
        </Fact>
        <Fact
          icon={<ShieldCheck size={14} className={secCounts?.high ? 'text-dev' : 'text-qa'} />}
          label="Security"
          value={
            secCounts
              ? `${secCounts.high} high · ${secCounts.medium} medium · ${secCounts.low} low`
              : sec && stepState(sec) === 'done'
                ? 'Reviewed'
                : 'Not reviewed'
          }
          tone={secCounts?.high ? 'dev' : sec && stepState(sec) === 'done' ? 'qa' : 'neutral'}
        >
          <div className="flex flex-col gap-0.5">
            {scans.map((s) => (
              <span key={s.id} className="flex min-w-0 items-center gap-1.5 text-xs text-ink-3">
                <span className="shrink-0 text-ink-2">{s.id === 'scan:secrets' ? 'gitleaks' : 'osv-scanner'}</span>
                <span className="truncate" title={runText(s) ?? undefined}>
                  {runText(s) ?? 'not run'}
                </span>
                {s.run?.log && (
                  <button type="button" className={cx(docLink, 'shrink-0')} onClick={() => onLog(s)}>
                    log
                  </button>
                )}
              </span>
            ))}
            {security.data && (
              <DocLink appId={appId} path="docs/09-security.md">
                09-security.md
              </DocLink>
            )}
          </div>
        </Fact>
        <Fact
          icon={<Smartphone size={14} className={runCounts?.fail ? 'text-research' : 'text-qa'} />}
          label="Device QA"
          value={
            runCounts
              ? `${runCounts.pass} pass · ${runCounts.fail} fail${runCounts.blocked ? ` · ${runCounts.blocked} blocked` : ''}`
              : qa && stepState(qa) === 'done'
                ? 'Run'
                : 'Not run'
          }
          tone={runCounts?.fail || runCounts?.blocked ? 'research' : qa && stepState(qa) === 'done' ? 'qa' : 'neutral'}
        >
          {device.data ? (
            <DocLink appId={appId} path="docs/07-tests/device-run.md">
              device-run.md
            </DocLink>
          ) : (
            <span className="text-xs text-ink-3">{qa?.run?.reason ?? 'docs/07-tests/device-run.md is missing'}</span>
          )}
        </Fact>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <Bug size={14} className={bugFiles.length ? 'text-dev' : 'text-qa'} />
          <span className="text-sm font-medium text-ink">
            {bugFiles.length
              ? `${bugFiles.length} open bug${bugFiles.length === 1 ? '' : 's'} in docs/08-bugs/`
              : 'No open bugs'}
          </span>
          {bugFiles.length > 0 && (
            <span className="text-xs text-ink-3">left after the fix rounds; approving ships them as known issues</span>
          )}
        </div>
        {bugFiles.length > 0 && (
          <div className="flex flex-col overflow-hidden rounded-lg border border-border">
            {bugFiles.map((f, i) => {
              const d = bugs[i]?.data;
              const sev = typeof d?.props.severity === 'string' ? d.props.severity.toLowerCase() : null;
              const mod = typeof d?.props.module === 'string' ? d.props.module : null;
              const title = /^#\s+(.+)$/m.exec(d?.body ?? '')?.[1]?.trim();
              return (
                <Link
                  key={f.path}
                  to="/apps/$appId/docs"
                  params={{ appId }}
                  search={{ file: f.path }}
                  className="flex min-w-0 items-center gap-2 border-b border-border px-2.5 py-1.5 last:border-b-0 hover:bg-sunken"
                  data-testid="g5-bug"
                >
                  <Tag tone={sev === 'high' ? 'dev' : sev === 'medium' ? 'research' : 'neutral'}>{sev ?? 'open'}</Tag>
                  <span className="min-w-0 truncate text-sm text-ink">{title ?? f.path.split('/').pop()}</span>
                  <span className="h-px min-w-2 flex-1" />
                  {mod && <span className="shrink-0 font-mono text-2xs text-ink-3">{mod}</span>}
                  <span className="shrink-0 font-mono text-2xs text-ink-3">{f.path.replace(/^docs\//, '')}</span>
                </Link>
              );
            })}
          </div>
        )}
      </div>

      {rejecting ? (
        <div className="flex flex-col gap-2">
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the box opens on the user's click
            autoFocus
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            maxLength={4000}
            placeholder="What should change? Build starts again from your note."
            className="w-full resize-y rounded-lg border border-border-strong bg-surface px-2.5 py-2 text-sm leading-[17px] text-ink outline-none placeholder:text-ink-3 focus:border-plan"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              kind="danger"
              disabled={!comment.trim() || decide.isPending}
              onClick={() => decide.mutate({ appId, phase: 'P5', decision: 'rejected', comment: comment.trim() })}
            >
              Send back
            </Button>
            <Button kind="ghost" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button
            kind="primary"
            size="md"
            disabled={decide.isPending}
            onClick={() => decide.mutate({ appId, phase: 'P5', decision: 'approved', comment: null })}
          >
            <Check size={14} />
            Approve build
          </Button>
          <Button size="md" onClick={() => setRejecting(true)} disabled={decide.isPending}>
            Request changes
          </Button>
          <span className="text-xs text-ink-3">Approving commits docs/ and finishes the app.</span>
        </div>
      )}
    </section>
  );
}

function Fact({
  icon,
  label,
  value,
  tone,
  children,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  tone: 'qa' | 'dev' | 'research' | 'neutral';
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-bg px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
        {icon}
        {label}
      </div>
      <div
        className={cx(
          'text-md font-semibold tabular-nums',
          tone === 'dev' ? 'text-dev' : tone === 'research' ? 'text-research' : 'text-ink',
        )}
      >
        {value}
      </div>
      {children}
    </div>
  );
}

function DocLink({ appId, path, children }: { appId: string; path: string; children: ReactNode }) {
  return (
    <Link to="/apps/$appId/docs" params={{ appId }} search={{ file: path }} className={docLink}>
      <FileText size={12} className="shrink-0" />
      <span className="truncate">{children}</span>
    </Link>
  );
}
