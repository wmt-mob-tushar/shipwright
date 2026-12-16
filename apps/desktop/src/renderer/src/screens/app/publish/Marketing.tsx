import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight, FolderOpen, Search } from 'lucide-react';
import { toast } from 'sonner';
import { AppHeader } from '../../../components/AppHeader';
import { Avatar, Button, Empty, Panel, PanelHeader, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { NameBrand } from './Naming';
import { Box, type MarketingData, shortDay, useAppId, usePhaseTag } from './shared';

const TRACK = ['P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'After'] as const;
const NAME: Record<string, string> = {
  P2: 'Research',
  P3: 'Plan',
  P4: 'Design',
  P5: 'Build',
  P6: 'Release',
  P7: 'Store',
  After: 'Launch',
};
const GATE: Record<string, string> = { P2: 'G2', P3: 'G3', P4: 'G4', P5: 'G5', P6: 'G6', P7: 'G7' };
const LIVE = ['queued', 'starting', 'running', 'pausing'];

/** Screen 34: the marketing track. Marketing files by phase (docs/10-marketing/), its agents and their sessions. */
export function Marketing() {
  const appId = useAppId();
  const trpc = useTRPC();
  const { tag, view } = usePhaseTag(appId);
  const { data: m } = useQuery({ ...trpc.publish.marketing.queryOptions({ appId }), refetchInterval: 20_000 });
  const open = useMutation(
    trpc.docs.open.mutationOptions({
      onSuccess: (ok) => !ok && toast.error('docs/10-marketing/ does not exist yet'),
      onError: (e) => toast.error(e.message),
    }),
  );
  const current = view?.current ?? null;

  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="marketing"
        tag={tag}
        sub="Marketing runs beside the pipeline: positioning and the release post at P6, the listing and ASO at P7. It writes to docs/10-marketing/ and hands work to other agents through files."
        actions={
          <>
            <Link
              to="/apps/$appId/marketing/aso"
              params={{ appId }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[11px] py-[5px] text-sm font-medium text-ink no-underline hover:bg-sunken"
            >
              <Search size={13} />
              ASO and SEO
            </Link>
            <Button onClick={() => open.mutate({ appId, path: 'docs/10-marketing' })}>
              <FolderOpen size={13} />
              Open 10-marketing/
            </Button>
          </>
        }
      />

      {!m && <div className="py-10 text-center text-sm text-ink-3">Loading marketing…</div>}
      {m && (
        <>
          <div className="grid w-full grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4" data-testid="marketing-agents">
            {m.agents.map((a) => (
              <AgentCard key={a.role} a={a} />
            ))}
          </div>

          <NameBrand appId={appId} />

          <Track files={m.files} current={current} />

          <div className="grid w-full grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
            <Sessions sessions={m.sessions} />
            <Ideas ideas={m.ideas} />
          </div>
        </>
      )}
    </div>
  );
}

function AgentCard({ a }: { a: MarketingData['agents'][number] }) {
  const live = a.last && LIVE.includes(a.last.state);
  return (
    <Panel className="flex gap-3 p-4">
      <Avatar team="marketing" size={40} />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-md font-semibold text-ink">{a.label}</span>
        <span className="text-xs text-ink-2">{a.why}</span>
        <span className="text-xs text-claude">
          {a.model} · {a.effort}
        </span>
        <span className="flex items-center gap-1.5 pt-1 text-xs">
          <span className={cx('size-1.5 rounded-full', live ? 'bg-qa' : 'bg-border-strong')} />
          <span className={live ? 'text-qa' : 'text-ink-2'}>
            {a.last
              ? `${live ? 'Running' : 'Idle'} · ${a.last.task.replace(/^P\d\s+/, '')}`
              : a.role === 'brand-namer'
                ? 'Idle · first runs in P3, after G2'
                : 'Idle · first runs in P6 and P7'}
          </span>
        </span>
      </div>
    </Panel>
  );
}

function Track({ files, current }: { files: MarketingData['files']; current: string | null }) {
  const other = files.filter((f) => !f.phase);
  return (
    <Box data-testid="marketing-track">
      <PanelHeader
        title="Marketing track"
        count="docs/10-marketing/"
        actions={
          <span className="flex items-center gap-2 text-xs text-ink-3">
            <span className="h-[3px] w-4 rounded-full bg-mkt" />
            Marketing line
          </span>
        }
      />
      <div className="overflow-x-auto px-[18px] pb-4">
        <div className="grid min-w-[1000px] grid-cols-7 gap-3">
          {TRACK.map((ph) => {
            const mine = files.filter((f) => f.phase === ph);
            const on = ph === current;
            return (
              <div key={ph} className="flex min-w-0 flex-col gap-2">
                <div className="flex items-baseline gap-1.5">
                  <span className="font-mono text-2xs text-ink-3">{ph === 'After' ? 'After' : ph}</span>
                  <span className="flex-1 text-md font-semibold text-ink">{NAME[ph]}</span>
                  {GATE[ph] && <span className="font-mono text-2xs text-ink-3">{GATE[ph]}</span>}
                </div>
                <div className="relative flex h-4 items-center">
                  <div className={cx('h-[3px] w-full rounded-full', mine.length ? 'bg-mkt' : 'bg-sunken')} />
                  <span
                    className={cx(
                      'absolute left-1/2 -translate-x-1/2 rounded-full border-2',
                      on
                        ? 'size-3.5 border-mkt bg-surface'
                        : mine.length
                          ? 'size-2.5 border-mkt bg-mkt'
                          : 'size-2.5 border-border-strong bg-surface',
                    )}
                  />
                </div>
                {mine.length === 0 && <span className="text-xs text-ink-3">Nothing yet</span>}
                {mine.map((f) => (
                  <FileCard key={f.path} f={f} />
                ))}
              </div>
            );
          })}
        </div>
        {other.length > 0 && (
          <div className="flex flex-col gap-2 pt-4">
            <span className="text-xs font-medium text-ink-3">Not tied to a phase</span>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {other.map((f) => (
                <FileCard key={f.path} f={f} />
              ))}
            </div>
          </div>
        )}
      </div>
    </Box>
  );
}

function FileCard({ f }: { f: MarketingData['files'][number] }) {
  const appId = useAppId();
  return (
    <Link
      to="/apps/$appId/docs"
      params={{ appId }}
      search={{ file: f.path.endsWith('/') ? undefined : f.path }}
      className="flex flex-col gap-0.5 rounded-lg border border-border bg-bg px-2.5 py-2 no-underline hover:border-border-strong"
      data-testid="marketing-file"
    >
      <span className="truncate font-mono text-xs text-ink">{f.name}</span>
      {f.summary && <span className="line-clamp-2 text-xs text-ink-3">{f.summary}</span>}
    </Link>
  );
}

function Sessions({ sessions }: { sessions: MarketingData['sessions'] }) {
  return (
    <Panel>
      <PanelHeader title="Marketing sessions" count="from the session log" divider />
      {!sessions.length && (
        <Empty
          title="No marketing sessions yet"
          body="The marketing agent first runs in P6 Release (the release post) and P7 Store (the listing and ASO); the store agent runs the pre-check."
        />
      )}
      {sessions.map((s) => (
        <Link
          key={s.id}
          to="/agents/session/$sessionId"
          params={{ sessionId: s.id }}
          className="flex items-start gap-3 border-b border-border px-[18px] py-3 no-underline last:border-b-0 hover:bg-hover"
        >
          <Avatar team="marketing" size={28} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex items-center gap-2 text-sm font-medium text-ink">
              {s.role}
              <ArrowRight size={11} className="text-ink-3" />
              <span className="truncate font-normal text-ink-2">{s.task.replace(/^P\d\s+/, '')}</span>
            </span>
            {s.summary && <span className="line-clamp-2 text-xs text-ink-3">{s.summary}</span>}
          </div>
          <span className="shrink-0 font-mono text-xs text-ink-3">
            {s.state} · {shortDay(s.at)}
          </span>
        </Link>
      ))}
    </Panel>
  );
}

function Ideas({ ideas }: { ideas: MarketingData['ideas'] }) {
  return (
    <Panel>
      <PanelHeader
        title="Ideas from marketing"
        actions={ideas.length ? <Tag tone="mkt">{ideas.length}</Tag> : null}
        divider
      />
      {!ideas.length && (
        <div className="px-[18px] py-4 text-xs text-ink-3">
          None yet. Marketing agents add ideas to docs/10-marketing/ideas.json as they work.
        </div>
      )}
      {ideas.map((i) => (
        <div key={i.title} className="flex flex-col gap-1.5 border-b border-border px-[18px] py-3 last:border-b-0">
          <span className="text-sm text-ink">{i.title}</span>
          <div className="flex flex-wrap gap-1.5">
            {i.tag && <Tag tone="mkt">{i.tag}</Tag>}
            {i.impact && <Tag>Impact {i.impact}</Tag>}
            {i.effort && <Tag>Effort {i.effort}</Tag>}
          </div>
        </div>
      ))}
    </Panel>
  );
}
