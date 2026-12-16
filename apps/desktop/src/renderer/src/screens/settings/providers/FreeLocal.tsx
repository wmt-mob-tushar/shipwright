import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, ExternalLink, KeyRound, RefreshCw, ShieldAlert, Unplug } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import type { FreeOverview, FreeProviderView, FreeTestResult } from '../../../../../main/freeapi';
import { Button, inputCls, Meter, Panel, PanelHeader, Pill, Select, Switch, Tag } from '../../../components/ui';
import { cx, fmtTokens } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';

const KIND: Record<FreeProviderView['kind'], { label: string; tone: 'qa' | 'plan' | 'research' }> = {
  local: { label: 'Local', tone: 'qa' },
  'free-cloud': { label: 'Free tier', tone: 'plan' },
  trial: { label: 'Trial', tone: 'research' },
};

/**
 * "Free & local" group: free cloud tiers and model servers on this machine, with limits, today's usage, data-use
 * notes, Connect (key → OS keychain) or "Detected locally", a Test button, and the routing policy. Used on
 * Settings › Providers (full) and Settings › Harnesses (compact: no per-role list).
 */
export function FreeLocalPanel({ compact = false }: { compact?: boolean }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const q = useQuery({ ...trpc.free.overview.queryOptions({ fresh: false }), refetchInterval: 30_000 });
  const refresh = () => void qc.invalidateQueries({ queryKey: trpc.free.overview.pathKey() });
  const policy = useMutation(
    trpc.free.setPolicy.mutationOptions({ onSuccess: refresh, onError: (e) => toast.error(e.message) }),
  );
  const detect = useMutation(
    trpc.free.detect.mutationOptions({
      onSuccess: (r) => {
        const on = r.filter((x) => x.running).length;
        toast.success(on ? `${on} local server${on === 1 ? '' : 's'} running` : 'No local model server running');
        refresh();
      },
    }),
  );
  const d = q.data;

  return (
    <Panel>
      <div data-testid="free-local">
        <PanelHeader
          divider
          title="Free & local"
          count={d ? `${d.providers.filter((p) => p.account).length} connected` : undefined}
          sub={d ? <span className="font-mono">catalogue {d.version}</span> : undefined}
          actions={
            d && (
              <>
                <span className="text-sm text-ink-2" data-testid="free-saved">
                  <span className="font-mono font-semibold text-qa">${d.saved.usd.toFixed(2)}</span> saved by free
                  providers · {d.saved.days} d
                </span>
                <span className="flex items-center gap-2 text-sm text-ink-2">
                  Use free providers
                  <Switch
                    checked={d.policy.enabled}
                    onChange={(v) => policy.mutate({ enabled: v })}
                    label="Use free providers"
                  />
                </span>
                <Button onClick={() => detect.mutate()} disabled={detect.isPending}>
                  <RefreshCw size={13} className={cx(detect.isPending && 'animate-spin')} /> Rescan local
                </Button>
              </>
            )
          }
        />
        {q.isError && (
          <div className="px-[18px] py-4 text-sm text-dev">Could not read free providers: {q.error.message}</div>
        )}
        {!d && q.isLoading && <div className="px-[18px] py-4 text-sm text-ink-3">Looking for local servers…</div>}
        {d && (
          <div className="flex flex-col gap-4 px-[18px] py-4">
            <p className="m-0 text-sm leading-5 text-ink-2">
              Light roles (triage, scouts, summaries, store and marketing drafts, analyst B) use these first when "Use
              free providers" is on; build, review and architect roles never do unless you opt them in below, and then
              only as overflow when plan logins are cooling. Limits are counted here and a 429 cools the provider until
              it resets.
            </p>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="free-cards">
              {d.providers.map((p) => (
                <FreeCard key={p.id} p={p} onChange={refresh} />
              ))}
            </div>
            {!compact && <RolePolicy d={d} onSet={(id, on) => policy.mutate({ role: { id, on } })} />}
          </div>
        )}
      </div>
    </Panel>
  );
}

function FreeCard({ p, onChange }: { p: FreeProviderView; onChange: () => void }) {
  const trpc = useTRPC();
  const [key, setKey] = useState('');
  const [extras, setExtras] = useState<Record<string, string>>({});
  const [result, setResult] = useState<FreeTestResult | null>(null);
  const [pick, setPick] = useState('');
  const connect = useMutation(
    trpc.free.connect.mutationOptions({
      onSuccess: () => {
        setKey('');
        setExtras({});
        toast.success(`${p.label} connected`);
        onChange();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const disconnect = useMutation(
    trpc.free.disconnect.mutationOptions({ onSuccess: onChange, onError: (e) => toast.error(e.message) }),
  );
  const test = useMutation(
    trpc.free.test.mutationOptions({
      onSuccess: (r) => {
        setResult(r);
        setPick(r.models?.[0] ?? '');
        onChange();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  // A retired model: use the one picked from the provider's live list, then test it straight away.
  const setModel = useMutation(
    trpc.free.setModel.mutationOptions({
      onSuccess: (r) => {
        toast.success(r.model ? `${p.label} now uses ${r.model}` : `${p.label} back on its listed models`);
        onChange();
        test.mutate({ id: p.id });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const k = KIND[p.kind];
  const local = p.kind === 'local';
  const running = !!p.detected?.running;
  const rpd = p.limits?.rpd ?? null;
  const cooling = p.account?.health === 'cooling';
  const toolModels = p.models.filter((m) => m.tools);

  return (
    <section
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border/70 bg-surface p-3"
      data-testid={`free-card-${p.id}`}
      aria-label={p.label}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-md font-semibold text-ink">{p.label}</div>
          <div className="truncate font-mono text-2xs text-ink-3">{p.baseUrl}</div>
        </div>
        <Pill tone={k.tone} dot>
          {k.label}
        </Pill>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {p.account ? (
          <span className={cx('font-semibold', cooling ? 'text-research' : 'text-qa')}>
            {cooling ? `Cooling until ${p.account.coolingUntil?.slice(11, 16)} UTC` : 'Connected'}
          </span>
        ) : local ? (
          <span className={cx('font-semibold', running ? 'text-qa' : 'text-ink-3')}>
            {running ? `Detected locally · ${p.detected?.models.length ?? 0} models` : 'Not running'}
          </span>
        ) : (
          <span className="font-semibold text-ink-3">Not connected</span>
        )}
        {p.card && <Tag tone="research">card needed</Tag>}
      </div>

      {p.limits && (
        <div className="flex flex-col gap-1">
          <div className="text-xs leading-4 text-ink-2">{p.limits.text}</div>
          {p.account && (
            <>
              <div className="flex justify-between font-mono text-2xs text-ink-3">
                <span>today</span>
                <span data-testid={`free-usage-${p.id}`}>
                  {p.usage.requests}
                  {rpd ? ` / ${rpd}` : ''} req · {fmtTokens(p.usage.tokens)} tok
                </span>
              </div>
              {rpd && <Meter pct={(p.usage.requests / rpd) * 100} tone="auto" />}
            </>
          )}
        </div>
      )}

      {p.chosenModel && (
        <div className="truncate font-mono text-2xs text-ink-2" data-testid={`free-model-${p.id}`}>
          using {p.chosenModel}
        </div>
      )}
      {(local ? p.detected?.models.length : toolModels.length) ? (
        <div className="flex flex-wrap gap-1">
          {(local ? (p.detected?.models ?? []) : toolModels.map((m) => m.label)).slice(0, 4).map((m) => (
            <Tag key={m}>{m}</Tag>
          ))}
        </div>
      ) : null}

      <p
        className={cx(
          'm-0 flex gap-1.5 text-xs leading-4',
          p.dataWarning ? 'rounded-md bg-research-soft px-2 py-1.5 text-research' : 'text-ink-3',
        )}
        data-testid={p.dataWarning ? `free-datause-${p.id}` : undefined}
      >
        {p.dataWarning && <ShieldAlert size={13} className="mt-px shrink-0" />}
        {p.dataUse}
      </p>

      {!p.account && !local && p.kind !== 'trial' && (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            connect.mutate({ id: p.id, key, extras });
          }}
        >
          {p.extras.map((x) => (
            <input
              key={x.name}
              className={inputCls}
              placeholder={x.stored ? `${x.label} (saved)` : x.label}
              aria-label={`${p.label} ${x.label}`}
              value={extras[x.name] ?? ''}
              onChange={(e) => setExtras({ ...extras, [x.name]: e.target.value })}
            />
          ))}
          <div className="flex gap-1.5">
            <input
              type="password"
              autoComplete="off"
              className={cx(inputCls, 'min-w-0 flex-1')}
              placeholder={p.keyStored ? 'Key saved in keychain' : `Paste ${p.keyName}`}
              aria-label={`${p.label} API key`}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <Button type="submit" kind="primary" disabled={connect.isPending || (!key && !p.keyStored)}>
              <KeyRound size={13} /> Connect
            </Button>
          </div>
        </form>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-1.5">
        {local && !p.account && running && (
          <Button kind="primary" onClick={() => connect.mutate({ id: p.id, extras: {} })} disabled={connect.isPending}>
            Use for free tier
          </Button>
        )}
        {(p.account || (local && running)) && (
          <Button onClick={() => test.mutate({ id: p.id })} disabled={test.isPending} aria-label={`Test ${p.label}`}>
            <Activity size={13} className={cx(test.isPending && 'animate-pulse')} /> Test
          </Button>
        )}
        {p.account && (
          <Button kind="ghost" onClick={() => disconnect.mutate({ id: p.id })} aria-label={`Disconnect ${p.label}`}>
            <Unplug size={13} /> Disconnect
          </Button>
        )}
        <a
          href={p.keyPage ?? p.docs}
          target="_blank"
          rel="noreferrer"
          className="ml-auto flex items-center gap-1 text-xs text-plan no-underline"
        >
          {p.keyPage ? 'Get a key' : 'Docs'} <ExternalLink size={11} />
        </a>
      </div>
      {result && (
        <div
          className={cx(
            'break-words rounded-md px-2 py-1.5 font-mono text-2xs leading-[14px]',
            result.ok
              ? 'bg-qa-soft text-qa'
              : result.retired
                ? 'bg-research-soft text-research'
                : 'bg-dev-soft text-dev',
          )}
          data-testid={`free-test-${p.id}`}
        >
          {result.ok ? 'OK' : 'Failed'} · {result.ms} ms · {result.text}
        </div>
      )}
      {result?.retired && !local && (
        <div className="flex flex-col gap-1.5" data-testid={`free-pick-${p.id}`}>
          {result.models?.length ? (
            <>
              <span className="text-2xs text-ink-3">
                {result.models.length} models available on {p.vendor} now
              </span>
              <div className="flex gap-1.5">
                <Select
                  size="sm"
                  wrapClassName="min-w-0 flex-1"
                  aria-label={`${p.label} model`}
                  value={pick}
                  onValue={setPick}
                >
                  {result.models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </Select>
                <Button
                  kind="primary"
                  disabled={!pick || setModel.isPending || test.isPending}
                  onClick={() => setModel.mutate({ id: p.id, model: pick })}
                >
                  Use & test
                </Button>
              </div>
            </>
          ) : (
            <span className="text-2xs text-ink-3">
              {p.vendor} did not return a model list. Pick a current model on{' '}
              <a href={p.keyPage ?? p.docs} target="_blank" rel="noreferrer" className="text-plan">
                its catalogue
              </a>
              .
            </span>
          )}
        </div>
      )}
      <div className="font-mono text-2xs text-ink-3">
        checked {p.sources[0]?.checked} ·{' '}
        <a href={p.sources[0]?.url} target="_blank" rel="noreferrer" className="text-ink-3">
          source
        </a>
      </div>
    </section>
  );
}

function RolePolicy({ d, onSet }: { d: FreeOverview; onSet: (role: string, on: boolean | null) => void }) {
  return (
    <div className="flex flex-col gap-2" data-testid="free-roles">
      <div className="text-sm font-semibold text-ink">Per role</div>
      <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-2 xl:grid-cols-3">
        {d.roles.map((r) => {
          const on = r.use !== 'never';
          return (
            <div key={r.role} className="flex items-center justify-between gap-2 border-b border-border py-1.5">
              <span className="min-w-0 truncate text-sm text-ink">
                {r.label}{' '}
                <span className="text-xs text-ink-3">
                  {r.light ? '· free first' : on ? '· overflow only' : '· plan only'}
                </span>
              </span>
              <Switch
                checked={r.own ?? r.light}
                onChange={(v) => onSet(r.role, v === r.light ? null : v)}
                label={`Free for ${r.label}`}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
