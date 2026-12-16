import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { Check, Circle, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AppHeader } from '../../components/AppHeader';
import { Button, Empty, Panel } from '../../components/ui';
import { cx } from '../../lib/format';
import { type AppRouter, useTRPC } from '../../lib/trpc';

type Out = inferRouterOutputs<AppRouter>;
type PanelData = Out['adminConfig']['panel'];
type Step = Out['pipeline']['view']['phases'][number]['steps'][number];

/**
 * The admin panel the agents built, shown live (the app's own pages, whatever they are). Until it is built, the
 * admin steps of Build that are still left.
 */
export function Admin() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  const trpc = useTRPC();
  const q = useQuery({ ...trpc.adminConfig.panel.queryOptions({ appId }), refetchInterval: 3_000 });
  const d = q.data;
  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader appId={appId} tab="admin" sub="The admin panel the agents built for this app, live." />
      {q.isLoading ? (
        <div className="py-16 text-center text-sm text-ink-3">Reading the admin panel…</div>
      ) : q.error ? (
        <Panel>
          <Empty title="The admin panel could not load" body={q.error.message} />
        </Panel>
      ) : d ? (
        d.built || d.deployedUrl ? (
          <LiveAdmin d={d} />
        ) : (
          <Remaining appId={appId} />
        )
      ) : null}
    </div>
  );
}

function LiveAdmin({ d }: { d: PanelData }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const start = useMutation(
    trpc.adminConfig.start.mutationOptions({
      onSettled: () => void qc.invalidateQueries({ queryKey: trpc.adminConfig.panel.queryKey({ appId: d.appId }) }),
    }),
  );
  const local = d.built && !!d.localUrl;
  const [source, setSource] = useState<'local' | 'deployed'>(local ? 'local' : 'deployed');
  const [frameKey, setFrameKey] = useState(0);
  // Start the local server once, by itself, when the panel is built and nothing answers on its port.
  const asked = useRef(false);
  useEffect(() => {
    if (source !== 'local' || !local || d.running || asked.current) return;
    if (d.run && d.run.state !== 'exited') return;
    asked.current = true;
    start.mutate({ appId: d.appId });
  }, [source, local, d.running, d.run, d.appId, start]);
  useEffect(() => {
    if (d.running) setFrameKey((k) => k + 1);
  }, [d.running]);
  const url = source === 'local' ? (d.running ? d.localUrl : null) : d.deployedUrl;
  const failed = source === 'local' && d.run?.state === 'exited' && !d.running;
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        {local && d.deployedUrl && (
          <div className="flex gap-1 rounded-lg bg-sunken p-0.5" role="tablist" aria-label="Which admin panel">
            {(['local', 'deployed'] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={source === v}
                onClick={() => setSource(v)}
                className={cx(
                  'rounded-md px-2.5 py-1 text-sm font-medium capitalize',
                  source === v ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
                )}
              >
                {v}
              </button>
            ))}
          </div>
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-3">{url ?? d.localUrl ?? ''}</span>
        {failed && (
          <Button
            onClick={() => {
              asked.current = false;
              start.mutate({ appId: d.appId });
            }}
          >
            Start again
          </Button>
        )}
        <Button onClick={() => setFrameKey((k) => k + 1)} disabled={!url} aria-label="Reload the admin panel">
          <RefreshCw size={13} /> Reload
        </Button>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[11px] py-[5px] text-sm font-medium text-ink no-underline hover:bg-sunken"
          >
            <ExternalLink size={13} /> Open in browser
          </a>
        )}
      </div>
      <div data-testid="admin-live">
        {url ? (
          <iframe
            key={frameKey}
            src={url}
            title="Admin panel"
            data-testid="admin-frame"
            // raw-colour: the admin page's own canvas is white in both themes until the page paints.
            className="block h-[78vh] min-h-[560px] w-full rounded-b-lg bg-white"
          />
        ) : (
          <div className="flex flex-col items-center gap-3 px-4 py-14 text-center">
            {failed ? (
              <>
                <span className="text-md font-medium text-ink">The admin panel did not start</span>
                <pre className="max-h-56 w-full max-w-[820px] overflow-auto rounded-lg bg-sunken p-3 text-left font-mono text-xs text-ink-2">
                  {d.run?.log.join('\n')}
                </pre>
              </>
            ) : (
              <>
                <Loader2 size={20} className="animate-spin text-ink-3 motion-reduce:animate-none" />
                <span className="text-sm text-ink-2">
                  {d.run?.state === 'installing' ? 'Installing the admin panel…' : 'Starting the admin panel…'}
                </span>
              </>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

const doneOf = (s: Step) => ['passed', 'done', 'skipped'].includes(s.run?.status ?? '') || s.session?.state === 'ended';
const runningOf = (s: Step) =>
  ['running', 'starting', 'queued'].includes(s.session?.state ?? '') || s.run?.status === 'running';

/** Until the admin module is built: its Build steps, with the ones still left. */
function Remaining({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const v = useQuery({ ...trpc.pipeline.view.queryOptions({ appId }), refetchInterval: 10_000 });
  const steps = (v.data?.phases.find((p) => p.id === 'P5')?.steps ?? []).filter((s) => s.module === 'admin');
  const left = steps.filter((s) => !doneOf(s)).length;
  return (
    <Panel>
      <div className="flex flex-col gap-3 px-[18px] py-4" data-testid="admin-remaining">
        <span className="text-md font-medium text-ink">
          {steps.length
            ? `The admin panel is being built: ${left} of ${steps.length} steps left`
            : 'The admin panel is not built yet'}
        </span>
        {steps.length ? (
          <ul className="flex flex-col gap-1.5">
            {steps.map((s) => {
              const done = doneOf(s);
              const running = !done && runningOf(s);
              return (
                <li key={s.id} className="flex items-center gap-2 text-sm">
                  {done ? (
                    <Check size={14} className="text-qa" />
                  ) : running ? (
                    <Loader2 size={14} className="animate-spin text-plan motion-reduce:animate-none" />
                  ) : (
                    <Circle size={14} className="text-ink-3" />
                  )}
                  <span className={done ? 'text-ink-3 line-through' : 'text-ink'}>{s.label}</span>
                  {running && <span className="text-xs text-plan">running</span>}
                </li>
              );
            })}
          </ul>
        ) : (
          <span className="text-sm text-ink-2">
            Build writes it as the admin module. It shows here, live, as soon as it is ready.
          </span>
        )}
      </div>
    </Panel>
  );
}
