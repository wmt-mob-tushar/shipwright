/**
 * Marketplace › Connectors: services an app is built with. "For this app" lists what the chosen app needs, found in
 * its own documents, dependencies and key list; the catalogue below adds any other. Installing stores the keys in the
 * keychain; agents then get the service's MCP tools and a note of what is connected (main/connectors.ts).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import { Check, ExternalLink, Globe, KeyRound, Plug, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FileDrop } from '../components/ConnectDialog';
import { Button, Empty, Field, inputCls, Modal, Select, Switch, Tag } from '../components/ui';
import { cx } from '../lib/format';
import { type AppRouter, useTRPC } from '../lib/trpc';
import { BrowserLoginDialog } from './app/backend/Connect';

type Out = inferRouterOutputs<AppRouter>;
type Conn = Out['connectors']['catalog']['items'][number];
type Rec = Out['connectors']['recommend'][number];

const KIND_LABEL = { local: 'MCP tools', remote: 'MCP tools (hosted)', keys: 'Keys only' } as const;

export function ConnectorsTab({ q }: { q: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const [appId, setAppId] = useState<string>('');
  useEffect(() => {
    if (!appId && apps[0]) setAppId(apps[0].id);
  }, [apps, appId]);
  const cat = useQuery(trpc.connectors.catalog.queryOptions({ appId: appId || null }));
  const recs = useQuery({ ...trpc.connectors.recommend.queryOptions({ appId }), enabled: !!appId });
  const [open, setOpen] = useState<Conn | null>(null);
  const [custom, setCustom] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: trpc.connectors.catalog.queryKey() });
    void qc.invalidateQueries({ queryKey: trpc.connectors.recommend.queryKey() });
  };
  const setApp = useMutation(trpc.connectors.setApp.mutationOptions({ onSuccess: refresh }));

  const items = cat.data?.items ?? [];
  const recIds = new Set((recs.data ?? []).map((r) => r.id));
  const ql = q.trim().toLowerCase();
  const match = (c: Conn) => !ql || `${c.name} ${c.vendor} ${c.category} ${c.description}`.toLowerCase().includes(ql);
  const rest = items.filter((c) => !recIds.has(c.id) && match(c));
  const byCat = new Map<string, Conn[]>();
  for (const c of rest) byCat.set(c.category, [...(byCat.get(c.category) ?? []), c]);
  const groups = [...byCat.entries()];
  const app = apps.find((a) => a.id === appId);

  return (
    <div className="flex flex-col gap-6" data-testid="connectors">
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="m-0 font-semibold text-base text-ink">For this app</h2>
          {apps.length > 0 && (
            <Select size="sm" aria-label="App" value={appId} onValue={setAppId}>
              {apps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          )}
          <span className="text-ink-3 text-xs">
            From its intake, PRD, architecture, dependencies and key list. Agents get what is connected; for what is
            not, they build against a mock you can switch later.
          </span>
          <Button
            kind="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => {
              void qc.fetchQuery(trpc.connectors.recommend.queryOptions({ appId, fresh: true })).then(refresh);
            }}
          >
            <RefreshCw size={13} /> Check again
          </Button>
        </div>
        {!appId ? (
          <Empty title="No app yet" body="Make an app, and its connectors show here." />
        ) : recs.isLoading ? (
          <div className="text-ink-3 text-sm">Reading {app?.name ?? 'the app'}…</div>
        ) : !recs.data?.length ? (
          <Empty
            title="Nothing needed yet"
            body="Its documents name no third-party service. They show here once the plan names them."
          />
        ) : (
          <div
            className="grid grid-cols-1 gap-3 @min-[700px]:grid-cols-2 @min-[1100px]:grid-cols-3"
            data-testid="connector-recs"
          >
            {recs.data
              .filter((r) => match(r.connector))
              .map((r) => (
                <RecCard
                  key={r.id}
                  rec={r}
                  onOpen={() => setOpen(r.connector)}
                  onToggle={(on) => setApp.mutate({ id: r.id, appId, on })}
                />
              ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <h2 className="m-0 font-semibold text-base text-ink">All connectors</h2>
          <Button kind="secondary" size="sm" className="ml-auto" onClick={() => setCustom(true)}>
            <Plus size={13} /> Add custom connector
          </Button>
        </div>
        {groups.map(([category, list]) => (
          <div key={category} className="flex flex-col gap-2">
            <div className="font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">{category}</div>
            <div className="grid grid-cols-1 gap-3 @min-[700px]:grid-cols-2 @min-[1100px]:grid-cols-3">
              {list.map((c) => (
                <ConnCard key={c.id} c={c} onOpen={() => !c.builtIn && setOpen(c)} />
              ))}
            </div>
          </div>
        ))}
        {cat.data?.oauthOnly?.length ? (
          <div className="text-ink-3 text-xs">
            Not here yet: {cat.data.oauthOnly.join(', ')}. They sign in only through a browser, which agents running in
            the background cannot do; add one as a custom connector if you have a key-based server for it.
          </div>
        ) : null}
      </section>

      {open && <InstallModal c={open} appName={app?.name ?? null} onClose={() => setOpen(null)} onDone={refresh} />}
      {custom && <CustomModal onClose={() => setCustom(false)} onDone={refresh} />}
    </div>
  );
}

function keysState(c: Conn) {
  const missing = c.keys.filter((k) => !k.stored).length;
  return { missing, ready: c.installed && missing === 0 };
}

function RecCard({ rec, onOpen, onToggle }: { rec: Rec; onOpen: () => void; onToggle: (on: boolean) => void }) {
  const c = rec.connector;
  const { missing, ready } = keysState(c);
  return (
    <div
      className={cx(
        'flex min-w-0 flex-col gap-2 rounded-xl border bg-surface p-[14px]',
        ready ? 'border-qa/40' : rec.level === 'needed' ? 'border-research/50' : 'border-border',
      )}
      data-testid={`rec-${c.id}`}
    >
      <div className="flex items-center gap-2">
        <Plug size={15} className="text-ink-2" />
        <span className="min-w-0 flex-1 truncate font-semibold text-ink text-sm">{c.name}</span>
        <Tag tone={rec.level === 'needed' ? 'research' : 'outline'}>
          {rec.level === 'needed' ? 'Needed' : 'Suggested'}
        </Tag>
      </div>
      <div className="line-clamp-2 text-ink-2 text-xs">{c.description}</div>
      <ul className="m-0 list-disc pl-4 text-2xs text-ink-3">
        {rec.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      <div className="mt-auto flex items-center gap-2">
        {c.installed ? (
          <>
            {ready ? (
              <Tag tone="qa">
                <Check size={11} /> Connected
              </Tag>
            ) : (
              <Tag tone="research">
                {missing} key{missing === 1 ? '' : 's'} missing
              </Tag>
            )}
            <span className="ml-auto flex items-center gap-1.5 text-2xs text-ink-3">
              For this app
              <Switch checked={!!c.onForApp} onChange={onToggle} label={`Use ${c.name} for this app`} />
            </span>
            <Button kind="ghost" size="sm" onClick={onOpen}>
              Keys
            </Button>
          </>
        ) : (
          <Button
            kind={rec.level === 'needed' ? 'primary' : 'secondary'}
            size="sm"
            className="ml-auto"
            onClick={onOpen}
          >
            <Plus size={13} /> Connect
          </Button>
        )}
      </div>
    </div>
  );
}

function ConnCard({ c, onOpen }: { c: Conn; onOpen: () => void }) {
  const { missing, ready } = keysState(c);
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={c.builtIn}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-[14px] text-left enabled:hover:border-border-strong"
    >
      <div className="flex items-center gap-2">
        <Plug size={15} className="text-ink-2" />
        <span className="min-w-0 flex-1 truncate font-semibold text-ink text-sm">{c.name}</span>
        {c.builtIn ? (
          <Tag tone="outline">Built in</Tag>
        ) : c.installed ? (
          <Tag tone={ready ? 'qa' : 'research'}>
            {ready ? 'Connected' : `${missing} key${missing === 1 ? '' : 's'} missing`}
          </Tag>
        ) : null}
      </div>
      <div className="line-clamp-2 text-ink-2 text-xs">{c.description}</div>
      <div className="text-2xs text-ink-3">
        {c.vendor} · {c.builtIn ? 'Settings › Crew setup' : KIND_LABEL[c.kind]}
      </div>
    </button>
  );
}

function InstallModal({
  c,
  appName,
  onClose,
  onDone,
}: {
  c: Conn;
  appName: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const [vals, setVals] = useState<Record<string, string>>({});
  const install = useMutation(
    trpc.connectors.install.mutationOptions({
      onSuccess: (r) => {
        toast.success(
          r.missing.length ? `${c.name} added; still missing ${r.missing.join(', ')}` : `${c.name} connected`,
        );
        onDone();
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const uninstall = useMutation(
    trpc.connectors.uninstall.mutationOptions({
      onSuccess: () => {
        toast.success(`${c.name} removed`);
        onDone();
        onClose();
      },
    }),
  );
  const test = useMutation(
    trpc.connectors.test.mutationOptions({
      onSuccess: (r) => (r.ok ? toast.success(r.detail) : toast.error(r.detail)),
    }),
  );
  // Browser sign-in through the service's CLI; afterwards its token is taken into the keychain.
  const [browserOpen, setBrowserOpen] = useState(false);
  const adopt = useMutation(
    trpc.connectors.adoptLogin.mutationOptions({
      onSuccess: (r) => {
        if (!r.ok) return;
        toast.success(r.detail);
        onDone();
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  return (
    <>
      <Modal
        open
        onClose={onClose}
        width={560}
        title={c.installed ? c.name : `Connect ${c.name}`}
        sub={c.description}
        footer={
          <div className="flex w-full items-center gap-2">
            {c.installed && (
              <>
                <Button kind="danger" size="sm" onClick={() => uninstall.mutate({ id: c.id, removeKeys: false })}>
                  Remove
                </Button>
                <Button kind="ghost" size="sm" onClick={() => test.mutate({ id: c.id })} disabled={test.isPending}>
                  {test.isPending ? 'Testing…' : 'Test'}
                </Button>
              </>
            )}
            <Button kind="ghost" className="ml-auto" onClick={onClose}>
              Cancel
            </Button>
            <Button
              kind="primary"
              disabled={install.isPending}
              onClick={() => install.mutate({ id: c.id, keys: vals })}
            >
              {c.installed ? 'Save' : 'Connect'}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          {c.browser && (
            <div className="flex flex-col gap-2 rounded-lg border border-border p-3" data-testid="browser-connect">
              <div className="flex items-center gap-2">
                <Button kind="primary" onClick={() => setBrowserOpen(true)}>
                  <Globe size={13} /> Sign in with browser
                </Button>
                <span className="text-ink-3 text-xs">
                  Through the {c.name} CLI: approve in your browser, no key to copy.
                </span>
              </div>
              {c.keys.length > 0 && (
                <div className="text-2xs text-ink-3 uppercase tracking-[0.6px]">or paste a key</div>
              )}
            </div>
          )}
          {c.keys.length === 0 ? (
            <div className="text-ink-2 text-sm">
              No key needed.{' '}
              {c.id === 'firebase' ? 'It uses the Firebase CLI sign-in (firebase login) of this computer.' : ''}
            </div>
          ) : (
            c.keys.map((k) => (
              <Field
                key={k.name}
                label={`${k.label} · ${k.name}`}
                hint={
                  <span>
                    {k.stored ? 'Stored in the keychain; leave empty to keep it. ' : ''}Where: {k.where}
                  </span>
                }
              >
                {k.name.endsWith('_JSON') || k.name.endsWith('PRIVATE_KEY') ? (
                  <FileDrop
                    field={{
                      name: k.name,
                      label: k.label,
                      stored: k.stored,
                      accept: k.name.endsWith('_JSON') ? '.json,application/json' : '.p8,.pem,.key,.txt',
                    }}
                    value={vals[k.name] ?? ''}
                    onValue={(t) => setVals((v) => ({ ...v, [k.name]: t }))}
                  />
                ) : (
                  <input
                    type="password"
                    autoComplete="off"
                    className={cx(inputCls, 'w-full font-mono')}
                    placeholder={k.stored ? '•••• stored' : 'Paste here'}
                    value={vals[k.name] ?? ''}
                    onChange={(e) => setVals({ ...vals, [k.name]: e.target.value })}
                  />
                )}
              </Field>
            ))
          )}
          <div className="flex flex-col gap-1 rounded-lg bg-sunken p-3 text-ink-2 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-ink">
              <KeyRound size={13} /> Where it is used
            </div>
            {c.kind !== 'keys' ? (
              <div>
                Its MCP tools go to {c.roles.length} agent roles ({c.roles.slice(0, 6).join(', ')}
                {c.roles.length > 6 ? '…' : ''}) in the apps that need it{appName ? `, such as ${appName}` : ''}.
              </div>
            ) : (
              <div>Agents of the apps that need it are told the key names, and read them from the environment.</div>
            )}
            <div>
              Keys stay in the OS keychain. Agents see the names only; values go into a session’s environment at start.
            </div>
            {c.docs && (
              <a href={c.docs} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-plan">
                Docs <ExternalLink size={11} />
              </a>
            )}
          </div>
        </div>
      </Modal>
      {c.browser && (
        <BrowserLoginDialog
          id={c.browser}
          open={browserOpen}
          onClose={() => {
            setBrowserOpen(false);
            adopt.mutate({ id: c.id });
          }}
        />
      )}
    </>
  );
}

const CUSTOM_ROLES = [
  'mobile-dev',
  'backend-dev',
  'web-dev',
  'supabase',
  'architect',
  'debugger',
  'reviewer',
  'qa-flow',
  'pm',
  'marketing',
];

function CustomModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const trpc = useTRPC();
  const [f, setF] = useState({ name: '', target: '', keyName: '', keyValue: '' });
  const [roles, setRoles] = useState<string[]>(['backend-dev', 'debugger']);
  const add = useMutation(
    trpc.connectors.addCustom.mutationOptions({
      onSuccess: () => {
        toast.success(`${f.name} added`);
        onDone();
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const isUrl = /^https?:\/\//.test(f.target.trim());
  const submit = () => {
    const parts = f.target.trim().split(/\s+/);
    add.mutate({
      name: f.name.trim(),
      ...(isUrl ? { url: f.target.trim() } : { command: parts[0] ?? '', args: parts.slice(1) }),
      keyName: f.keyName.trim() || undefined,
      keyValue: f.keyValue || undefined,
      roles,
    });
  };
  return (
    <Modal
      open
      onClose={onClose}
      width={560}
      title="Add custom connector"
      sub="Any MCP server: a hosted one (URL and bearer key) or a local command."
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button kind="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            kind="primary"
            disabled={!f.name.trim() || !f.target.trim() || !roles.length || add.isPending}
            onClick={submit}
          >
            Add
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Name">
          <input
            className={cx(inputCls, 'w-full')}
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
          />
        </Field>
        <Field label="Server URL or command" hint="https://mcp.example.com/mcp, or npx -y some-mcp-server --flag">
          <input
            className={cx(inputCls, 'w-full font-mono')}
            value={f.target}
            onChange={(e) => setF({ ...f, target: e.target.value })}
          />
        </Field>
        <Field
          label="Key name (optional for a command)"
          hint="Upper case, e.g. ACME_API_KEY. The server reads it from env."
        >
          <input
            className={cx(inputCls, 'w-full font-mono')}
            value={f.keyName}
            onChange={(e) => setF({ ...f, keyName: e.target.value.toUpperCase() })}
          />
        </Field>
        {f.keyName && (
          <Field label="Key value" hint="Stored in the OS keychain.">
            <input
              type="password"
              autoComplete="off"
              className={cx(inputCls, 'w-full font-mono')}
              value={f.keyValue}
              onChange={(e) => setF({ ...f, keyValue: e.target.value })}
            />
          </Field>
        )}
        <Field label="Agent roles that get it">
          <div className="flex flex-wrap gap-1.5">
            {CUSTOM_ROLES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRoles(roles.includes(r) ? roles.filter((x) => x !== r) : [...roles, r])}
                className={cx(
                  'rounded-full border px-2.5 py-0.5 font-mono text-2xs',
                  roles.includes(r) ? 'border-plan bg-plan-soft text-plan' : 'border-border text-ink-2',
                )}
              >
                {r}
              </button>
            ))}
          </div>
        </Field>
      </div>
    </Modal>
  );
}
