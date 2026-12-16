import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Apple, ArrowRight, Download, KeyRound, Play, Plus, RefreshCw, Send, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { AppHeader } from '../../../components/AppHeader';
import {
  Avatar,
  Button,
  Empty,
  Field,
  inputCls,
  Modal,
  Panel,
  PanelHeader,
  Select,
  Switch,
} from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import {
  Box,
  type Check,
  longDay,
  type Precheck,
  RESULT,
  ResultBadge,
  Ring,
  useAppId,
  usePhaseTag,
  useRoleLabel,
} from './shared';

type Filter = 'all' | 'work' | 'pass';
const STORE: Record<string, string> = { apple: 'App Store', google: 'Google Play' };

/** Screen 33: the store guidelines pre-check (P7), run any time; Store connect stays off until its keys are stored. */
export function Store() {
  const appId = useAppId();
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { tag } = usePhaseTag(appId);
  const roleLabel = useRoleLabel();
  const [filter, setFilter] = useState<Filter>('all');
  const [section, setSection] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const q = useQuery({ ...trpc.publish.precheck.queryOptions({ appId }), refetchInterval: 15_000 });
  const p = q.data;
  const refresh = () => void qc.invalidateQueries({ queryKey: trpc.publish.pathKey() });
  const rerun = useMutation(
    trpc.publish.rerun.mutationOptions({
      onSuccess: (r) => {
        toast.success('Script checks re-run', { description: `${r.summary}. The store agent's checks run with P7.` });
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const exportReport = useMutation(
    trpc.publish.exportReport.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Report written to ${r.path}`);
        void navigate({ to: '/apps/$appId/docs', params: { appId }, search: { file: r.path } });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const sendFixes = useMutation(
    trpc.publish.sendFixes.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Fixes sent to ${r.started.map((s) => roleLabel(s.role)).join(', ')}`);
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const toNeeds = useMutation(
    trpc.publish.manualToNeeds.mutationOptions({
      onSuccess: (r) => {
        toast.success(
          r.added ? `${r.added} manual item${r.added === 1 ? '' : 's'} added to Needs you` : 'Already in Needs you',
        );
        refresh();
        void qc.invalidateQueries({ queryKey: trpc.needs.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const checks = p?.checks ?? [];
  const work = checks.filter((c) => c.result !== 'pass');
  const passing = checks.filter((c) => c.result === 'pass');
  const inSection = (c: Check) => !section || `${c.platform}:${c.section}` === section;
  const shown = (filter === 'all' ? checks : filter === 'work' ? work : passing)
    .filter(inSection)
    .sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result));
  const fixes = checks.filter(
    (c) => (c.result === 'fail' || c.result === 'warning') && c.route && c.route !== 'you' && !p?.sent[c.id]?.live,
  );
  const manual = checks.filter((c) => c.result === 'manual' && !p?.inNeeds.includes(c.id));
  const nothingRan = !!p && !p.ranAt && !p.agentRanAt;
  const platforms = p?.platforms.map((x) => (x === 'apple' ? 'iOS' : 'Android')).join(' and ') ?? '';

  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="store"
        tag={tag}
        sub="Pre-check against built-in App Store and Google Play rules before P7 · run any time"
        actions={
          <>
            <Button onClick={() => rerun.mutate({ appId })} disabled={rerun.isPending}>
              <RefreshCw size={13} className={cx(rerun.isPending && 'animate-spin')} />
              Re-run check
            </Button>
            <Button onClick={() => exportReport.mutate({ appId })} disabled={!p || exportReport.isPending}>
              <Download size={13} />
              Export report
            </Button>
          </>
        }
      />

      {q.isError && <Panel className="p-5 text-sm text-dev">{q.error.message}</Panel>}
      {!p && !q.isError && <div className="py-10 text-center text-sm text-ink-3">Loading the pre-check…</div>}

      {p && (
        <div className="grid w-full grid-cols-1 items-start gap-5 xl:grid-cols-[250px_minmax(0,1fr)_320px]">
          <Library p={p} section={section} onSection={setSection} onAdd={() => setAdding(true)} />

          <Box data-testid="store-checks">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-[14px] py-2.5">
              <div className="flex rounded-lg bg-sunken p-0.5">
                {(
                  [
                    ['all', `All ${checks.length}`],
                    ['work', `Needs work ${work.length}`],
                    ['pass', `Passing ${passing.length}`],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setFilter(id)}
                    className={cx(
                      'rounded-md px-3 py-1 text-sm font-medium',
                      filter === id ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="text-xs text-ink-3">{platforms}</span>
            </div>
            {nothingRan && (
              <div className="border-b border-border bg-hover px-[18px] py-3 text-sm text-ink-2">
                Nothing has been checked yet. <b className="font-medium text-ink">Re-run check</b> runs the free script
                checks on the code now (target SDK, purpose strings, account deletion, privacy manifest); the store
                agent checks the rest in P7 Store and writes docs/11-store/precheck.json.
              </div>
            )}
            {shown.length === 0 ? (
              <Empty
                title={filter === 'pass' ? 'Nothing passes yet' : 'Nothing to show'}
                body={
                  section ? 'No rules in this section for this filter.' : 'Change the filter to see the other rules.'
                }
              />
            ) : (
              shown.map((c) => (
                <CheckRow
                  key={c.id}
                  c={c}
                  roleLabel={roleLabel}
                  sent={p.sent[c.id]}
                  inNeeds={p.inNeeds.includes(c.id)}
                  sectionTitle={(id) => p.sections.find((x) => x.platform === 'google' && x.id === id)?.title}
                />
              ))
            )}
          </Box>

          <div className="flex flex-col gap-5">
            <Score
              p={p}
              fixes={fixes.length}
              manual={manual.length}
              onFixes={() => sendFixes.mutate({ appId })}
              onManual={() => toNeeds.mutate({ appId })}
              busy={sendFixes.isPending || toNeeds.isPending}
            />
            <Changes p={p} />
            <Connect />
          </div>
        </div>
      )}
      <AddRule open={adding} onClose={() => setAdding(false)} sections={p?.sections ?? []} />
    </div>
  );
}

const ORDER = ['fail', 'warning', 'manual', 'unchecked', 'pass'];

function PlatformTile({ platform }: { platform: string }) {
  const apple = platform === 'apple';
  const Icon = apple ? Apple : Play;
  return (
    <span
      className={cx(
        'flex size-7 shrink-0 items-center justify-center rounded-lg border',
        apple ? 'border-ink bg-ink text-on-ink' : 'border-qa/40 bg-sunken text-qa',
      )}
    >
      <Icon size={14} />
    </span>
  );
}

function CheckRow({
  c,
  roleLabel,
  sent,
  inNeeds,
  sectionTitle,
}: {
  c: Check;
  sectionTitle: (id: string) => string | undefined;
  roleLabel: (r: string | null) => string;
  sent?: { session: string; live: boolean };
  inNeeds: boolean;
}) {
  const routed = c.result === 'pass' || c.result === 'unchecked' ? null : c.route;
  return (
    <div
      data-testid="store-check"
      data-rule={c.id}
      data-result={c.result}
      className={cx(
        'flex items-start gap-3 border-b border-border px-[14px] py-3 last:border-b-0',
        c.result === 'fail' && 'bg-dev-soft/40',
      )}
    >
      <PlatformTile platform={c.platform} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 font-mono text-xs text-ink-2" title={c.id}>
            {c.platform === 'apple' ? c.id : (sectionTitle(c.section) ?? c.id)}
          </span>
          <span className="min-w-0 text-sm font-medium text-ink">{c.title}</span>
          {c.custom && <span className="text-2xs text-ink-3">your rule</span>}
        </div>
        <span className="text-xs text-ink-3" title={c.fix ?? undefined}>
          {c.evidence}
        </span>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <ResultBadge result={c.result} />
        {routed && (
          <span className="text-xs text-ink-3">
            {sent ? (
              <Link to="/agents/session/$sessionId" params={{ sessionId: sent.session }} className="hover:text-ink">
                {sent.live ? 'fixing' : 'sent'} · {roleLabel(routed)}
              </Link>
            ) : inNeeds ? (
              '→ in Needs you'
            ) : (
              `→ ${roleLabel(routed)}`
            )}
          </span>
        )}
        {c.result === 'pass' && c.by === 'you' && <span className="text-xs text-ink-3">by you</span>}
      </div>
    </div>
  );
}

function Library({
  p,
  section,
  onSection,
  onAdd,
}: {
  p: Precheck;
  section: string | null;
  onSection: (s: string | null) => void;
  onAdd: () => void;
}) {
  const groups = [
    { platform: 'apple', title: 'App Store Review Guidelines', icon: Apple },
    { platform: 'google', title: 'Google Play policies', icon: Play },
  ].filter((g) => p.platforms.includes(g.platform as 'apple' | 'google'));
  const issues = (platform: string, id: string) =>
    p.checks.some(
      (c) => c.platform === platform && c.section === id && (c.result === 'fail' || c.result === 'warning'),
    );
  return (
    <Box data-testid="guideline-library">
      <PanelHeader title="Guideline library" divider />
      {groups.map((g) => (
        <div key={g.platform} className="flex flex-col gap-0.5 border-b border-border px-3 py-2.5">
          <div className="flex items-center gap-2 px-1.5 py-1 text-sm font-semibold text-ink">
            <g.icon size={14} />
            {g.title}
          </div>
          {p.sections
            .filter((s) => s.platform === g.platform)
            .map((s) => {
              const key = `${s.platform}:${s.id}`;
              const on = section === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onSection(on ? null : key)}
                  className={cx(
                    'flex items-center justify-between rounded-md px-2 py-1.5 text-left text-sm',
                    on ? 'bg-sunken text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink',
                    issues(s.platform, s.id) && 'font-semibold text-ink',
                  )}
                >
                  <span className="truncate">{g.platform === 'apple' ? `${s.id} · ${s.title}` : s.title}</span>
                  <span className="font-mono text-2xs font-normal text-ink-3">{s.rules}</span>
                </button>
              );
            })}
        </div>
      ))}
      <div className="flex flex-col gap-2 px-[18px] py-3.5">
        <span className="text-sm font-semibold text-ink">Rules synced {longDay(p.synced)}</span>
        <p className="m-0 text-xs leading-[16px] text-ink-3">
          Catalogue {p.version}, bundled with Shipwright. Always confirm with the official pages before you submit.
        </p>
        <div>
          <Button onClick={onAdd}>
            <Plus size={13} />
            Add your own rule
          </Button>
        </div>
      </div>
    </Box>
  );
}

function Score({
  p,
  fixes,
  manual,
  onFixes,
  onManual,
  busy,
}: {
  p: Precheck;
  fixes: number;
  manual: number;
  onFixes: () => void;
  onManual: () => void;
  busy: boolean;
}) {
  const keys = ['pass', 'fail', 'warning', 'manual', 'unchecked'] as const;
  return (
    <Box className="flex flex-col items-center gap-4 p-[18px]" data-testid="store-score">
      <Ring segments={keys.map((k) => ({ value: p.counts[k], color: RESULT[k]!.ring }))} size={132} stroke={13}>
        <span className="text-[28px] font-semibold tracking-[-0.5px] text-ink tabular-nums">
          {p.counts.pass}/{p.total}
        </span>
      </Ring>
      <span className={cx('text-base font-semibold', p.ready ? 'text-qa' : 'text-dev')}>
        {p.ready ? 'Ready to submit' : 'Not ready to submit'}
      </span>
      <div className="flex w-full flex-col gap-1.5">
        {keys
          .filter((k) => k !== 'unchecked' || p.counts.unchecked > 0)
          .map((k) => (
            <div key={k} className="flex items-center gap-2 text-sm">
              <span className={cx('size-2 rounded-full', RESULT[k]!.dot)} />
              <span className="flex-1 text-ink-2">{RESULT[k]!.label}</span>
              <span className="font-mono text-ink">{p.counts[k]}</span>
            </div>
          ))}
      </div>
      <Button kind="primary" size="md" className="w-full justify-center" disabled={!fixes || busy} onClick={onFixes}>
        <Send size={14} />
        Send {fixes} fix{fixes === 1 ? '' : 'es'} to agents
      </Button>
      <Button size="md" className="-mt-2 w-full justify-center" disabled={!manual || busy} onClick={onManual}>
        Add {manual} manual item{manual === 1 ? '' : 's'} to Needs you
      </Button>
    </Box>
  );
}

const CHANGE_TEXT: Record<string, { text: string; tone: string }> = {
  pass: { text: 'passes', tone: 'text-qa' },
  fail: { text: 'fails', tone: 'text-dev' },
  warning: { text: 'needs a look', tone: 'text-research' },
  manual: { text: 'needs you', tone: 'text-plan' },
  unchecked: { text: 'not checked yet', tone: 'text-ink-3' },
  'n/a': { text: 'does not apply', tone: 'text-ink-3' },
};

function Changes({ p }: { p: Precheck }) {
  return (
    <Panel className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2.5">
        <Avatar team="marketing" size={28} />
        <h3 className="m-0 text-base font-semibold text-ink">Rule changes since last sync</h3>
      </div>
      {p.changes.length === 0 && <span className="text-xs text-ink-3">No rule changes for these stores.</span>}
      {p.changes.map((c) => {
        const t = CHANGE_TEXT[c.status] ?? CHANGE_TEXT.unchecked!;
        return (
          <div key={c.title} className="flex flex-col gap-1 rounded-lg bg-sunken px-3 py-2.5">
            <span className="text-2xs text-ink-3">
              {c.platform === 'apple' ? 'Apple' : 'Play'} · since {c.since}
            </span>
            <span className="text-sm text-ink">{c.title}</span>
            <span className={cx('text-xs', t.tone)}>This app {t.text}</span>
          </div>
        );
      })}
    </Panel>
  );
}

/** Store connect: off by default. Turning it on needs its keys in the OS keychain; nothing is uploaded today. */
function Connect() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data } = useQuery(trpc.publish.connect.queryOptions());
  const [key, setKey] = useState<string | null>(null);
  const set = useMutation(
    trpc.publish.setConnect.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.publish.connect.queryKey() }),
      onError: (e) => toast.error(e.message),
    }),
  );
  if (!data) return null;
  const anyOn = data.apple.on || data.google.on;
  return (
    <Box className="flex flex-col gap-3 p-4" data-testid="store-connect">
      <div className="flex items-center gap-2">
        <ShieldCheck size={15} className="text-ink-2" />
        <h3 className="m-0 flex-1 text-base font-semibold text-ink">Store connect: {anyOn ? 'On' : 'Off'}</h3>
      </div>
      <p className="m-0 text-xs leading-[16px] text-ink-3">
        Off: nothing talks to App Store Connect or Play Console. You submit by hand with the drafts in docs/11-store and
        docs/10-marketing. Turning it on needs these keys in the OS keychain.
      </p>
      {(['apple', 'google'] as const).map((pl) => {
        const c = data[pl];
        return (
          <div key={pl} className="flex flex-col gap-1.5 rounded-lg border border-border px-3 py-2.5">
            <div className="flex items-center gap-2">
              {pl === 'apple' ? <Apple size={14} /> : <Play size={14} />}
              <span className="flex-1 text-sm font-medium text-ink">{STORE[pl]}</span>
              <span className="text-xs text-ink-3">{c.on ? 'On' : 'Off'}</span>
              <Switch
                checked={c.on}
                onChange={(on) => set.mutate({ platform: pl, on })}
                label={`${STORE[pl]} connect`}
              />
            </div>
            {c.needs.map((n) => (
              <div key={n.name} className="flex items-center gap-2 text-xs">
                <span className={cx('size-1.5 rounded-full', n.stored ? 'bg-qa' : 'bg-border-strong')} />
                <span className="min-w-0 flex-1 text-ink-2" title={n.what}>
                  <span className="font-mono">{n.name}</span> · {n.stored ? 'in keychain' : n.what}
                </span>
                {!n.stored && (
                  <button
                    type="button"
                    onClick={() => setKey(n.name)}
                    className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
                  >
                    <KeyRound size={11} />
                    Add
                  </button>
                )}
              </div>
            ))}
          </div>
        );
      })}
      <SecretDialog name={key} onClose={() => setKey(null)} />
    </Box>
  );
}

export function SecretDialog({ name, onClose }: { name: string | null; onClose: () => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [value, setValue] = useState('');
  const save = useMutation(
    trpc.secrets.save.mutationOptions({
      onSuccess: () => {
        toast.success(`${name} saved to the keychain`);
        setValue('');
        void qc.invalidateQueries({ queryKey: trpc.publish.pathKey() });
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  return (
    <Modal
      open={!!name}
      onClose={onClose}
      title={`Add ${name ?? ''}`}
      sub="Stored only in the OS keychain (service shipwright). Shipwright never shows it again or writes it to a file."
      width={520}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button
            kind="primary"
            disabled={!value.trim() || save.isPending}
            onClick={() => name && save.mutate({ name, value })}
          >
            Save to keychain
          </Button>
        </>
      }
    >
      <textarea
        className={cx(inputCls, 'h-28 w-full py-2 font-mono text-xs')}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Paste the value"
      />
    </Modal>
  );
}

function AddRule({
  open,
  onClose,
  sections,
}: {
  open: boolean;
  onClose: () => void;
  sections: { platform: string; id: string; title: string }[];
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [f, setF] = useState({
    platform: 'apple' as 'apple' | 'google',
    section: '',
    id: '',
    title: '',
    check: 'agent' as 'agent' | 'manual',
  });
  const add = useMutation(
    trpc.publish.addRule.mutationOptions({
      onSuccess: () => {
        toast.success('Rule added: the next pre-check includes it');
        void qc.invalidateQueries({ queryKey: trpc.publish.pathKey() });
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const secs = sections.filter((s) => s.platform === f.platform);
  const section = f.section || secs[0]?.id || '';
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add your own rule"
      sub="The store agent checks it with the built-in rules from the next P7 run."
      width={560}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button
            kind="primary"
            disabled={!f.id.trim() || f.title.trim().length < 3 || !section || add.isPending}
            onClick={() => add.mutate({ ...f, section })}
          >
            Add rule <ArrowRight size={13} />
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Store">
          <Select
            value={f.platform}
            onChange={(e) => setF({ ...f, platform: e.target.value as 'apple' | 'google', section: '' })}
          >
            <option value="apple">App Store</option>
            <option value="google">Google Play</option>
          </Select>
        </Field>
        <Field label="Section">
          <Select value={section} onChange={(e) => setF({ ...f, section: e.target.value })}>
            {secs.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Rule id">
          <input
            className={inputCls}
            value={f.id}
            onChange={(e) => setF({ ...f, id: e.target.value })}
            placeholder="team-01"
          />
        </Field>
        <Field label="Checked by">
          <Select value={f.check} onChange={(e) => setF({ ...f, check: e.target.value as 'agent' | 'manual' })}>
            <option value="agent">Store agent</option>
            <option value="manual">You (manual)</option>
          </Select>
        </Field>
        <div className="col-span-2">
          <Field label="Rule">
            <input
              className={inputCls}
              value={f.title}
              onChange={(e) => setF({ ...f, title: e.target.value })}
              placeholder="Paywall shows the trial length before the price"
            />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
