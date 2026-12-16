import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button, inputCls, Panel, PanelHeader } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { BrowserLoginDialog } from '../app/backend/Connect';

const DOT: Record<string, string> = {
  connected: 'bg-qa',
  disconnected: 'bg-border-strong',
  off: 'bg-border-strong',
  missing: 'bg-research',
  error: 'bg-dev',
  skipped: 'bg-border',
};
const STATE: Record<string, string> = {
  connected: 'Connected',
  disconnected: 'Not connected',
  off: 'Off',
  missing: 'Not installed',
  error: 'Needs attention',
  skipped: 'Optional · skipped',
};

/**
 * Settings › Connections: every outside account in one list (rows come from the main process, ./connections),
 * with what's connected and how to connect it. Tokens go to the OS keychain and are never shown.
 */
export function Connections() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const list = useQuery(trpc.connections.list.queryOptions());
  const [login, setLogin] = useState<string | null>(null);
  const [tokenFor, setTokenFor] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const inv = () => {
    void qc.invalidateQueries({ queryKey: trpc.connections.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.backend.pathKey() });
  };
  const save = useMutation(
    trpc.connections.setToken.mutationOptions({
      onSuccess: (r) => {
        toast.success('Connected', { description: r.who ?? 'Token saved in the keychain' });
        setTokenFor(null);
        setToken('');
        inv();
      },
      onError: (e) => toast.error("Couldn't connect", { description: e.message }),
    }),
  );
  const clear = useMutation(trpc.connections.clearToken.mutationOptions({ onSuccess: inv }));

  return (
    <div className="flex w-full flex-col gap-4">
      <div>
        <h1 className="m-0 text-xl font-semibold">Connections</h1>
        <p className="m-0 mt-1 max-w-3xl text-sm text-ink-2">
          Outside accounts your apps use. Each is connected once for every app; tokens go to the OS keychain and agents
          only see variable names.
        </p>
      </div>
      <Panel>
        <PanelHeader
          title="Accounts and tools"
          count={list.data?.filter((r) => r.state === 'connected').length}
          sub={list.data ? `of ${list.data.length} connected` : undefined}
          actions={
            <Button onClick={() => void list.refetch()} disabled={list.isFetching}>
              <RefreshCw size={12} className={list.isFetching ? 'animate-spin' : ''} /> Re-check
            </Button>
          }
          divider
        />
        {list.isPending ? (
          <div className="flex items-center gap-2 px-4 py-6 text-sm text-ink-3">
            <Loader2 size={14} className="animate-spin" /> Checking each connection…
          </div>
        ) : (
          <div className="divide-y divide-border" data-testid="connections">
            {(list.data ?? []).map((r) => (
              <div key={r.id} className="flex flex-col gap-2 px-4 py-3" data-connection={r.id} data-state={r.state}>
                <div className="flex flex-wrap items-center gap-3">
                  <span className={cx('size-2.5 shrink-0 rounded-full', DOT[r.state])} title={STATE[r.state]} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-md font-semibold">{r.label}</span>
                      <span className="text-xs text-ink-3">{STATE[r.state]}</span>
                    </div>
                    <div className="truncate text-xs text-ink-2">
                      {[r.who, r.detail].filter(Boolean).join(' · ') || r.description}
                    </div>
                  </div>
                  {r.fix && (
                    <Button
                      onClick={() => {
                        void navigator.clipboard.writeText(r.fix!.command);
                        toast.success('Copied', { description: r.fix!.command });
                      }}
                      title={r.fix.command}
                    >
                      <Copy size={12} /> {r.fix.label}
                    </Button>
                  )}
                  {r.browserLogin && r.state !== 'connected' && r.state !== 'missing' && (
                    <Button kind="primary" onClick={() => setLogin(r.id)}>
                      Connect
                    </Button>
                  )}
                  {r.login && r.state === 'skipped' && (
                    <Button
                      kind="ghost"
                      onClick={() => {
                        void navigator.clipboard.writeText(r.login!);
                        toast.success('Copied', {
                          description: `Optional: run ${r.login} in a terminal, then Re-check.`,
                        });
                      }}
                      title={`Run ${r.login} in a terminal`}
                    >
                      <Copy size={12} /> {r.login}
                    </Button>
                  )}
                  {r.token?.saved && (
                    <Button
                      kind="ghost"
                      onClick={() => clear.mutate({ id: r.id })}
                      title="Remove the saved token from the keychain"
                    >
                      {r.id === 'supabase' ? 'Forget pasted token' : 'Disconnect'}
                    </Button>
                  )}
                  {r.token && !r.token.saved && r.optional && (
                    <button
                      type="button"
                      className="text-xs text-plan hover:underline"
                      onClick={() => setTokenFor(r.id)}
                    >
                      Add key
                    </button>
                  )}
                  {r.link && (
                    <a href={`#${r.link}`} className="text-sm text-plan no-underline hover:underline">
                      Open
                    </a>
                  )}
                </div>
                {tokenFor === r.id && r.token && (
                  <form
                    className="flex flex-wrap items-center gap-2 pl-5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      save.mutate({ id: r.id, token: token.trim() });
                    }}
                  >
                    <input
                      className={cx(inputCls, 'w-80 font-mono')}
                      type="password"
                      autoComplete="off"
                      placeholder={r.token.placeholder}
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                    />
                    <Button kind="primary" type="submit" disabled={save.isPending || token.trim().length < 8}>
                      Save
                    </Button>
                    <Button onClick={() => setTokenFor(null)}>Cancel</Button>
                    <a
                      href={r.token.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-plan no-underline hover:underline"
                    >
                      Get a token <ExternalLink size={10} className="inline" />
                    </a>
                  </form>
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>
      {login && <BrowserLoginDialog id={login} open onClose={() => setLogin(null)} />}
    </div>
  );
}
