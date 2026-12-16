import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Circle, CircleCheck, CircleDot, FolderOpen, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { StickyHeader } from '../../../components/StickyHeader';
import { Avatar, Button, Panel, PanelHeader, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { Box, type MarketingData, Ring, useAppId } from './shared';

const SECTIONS = [
  ['ideas', 'Ideas'],
  ['aso', 'ASO'],
  ['seo', 'SEO'],
  ['content', 'Content'],
  ['launch', 'Launch'],
] as const;

/** Screen 35: ASO and SEO, read from docs/10-marketing/ (keywords, the listing draft, SEO audit, articles, launch plan). */
export function Aso() {
  const appId = useAppId();
  const trpc = useTRPC();
  const { data: m } = useQuery({ ...trpc.publish.marketing.queryOptions({ appId }), refetchInterval: 20_000 });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const mkt = roles.find((r) => r.role === 'marketing');
  const open = useMutation(
    trpc.docs.open.mutationOptions({
      onSuccess: (ok) => !ok && toast.error('docs/10-marketing/ does not exist yet'),
      onError: (e) => toast.error(e.message),
    }),
  );
  const jump = (id: string) =>
    document.getElementById(`aso-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <div className="flex w-full flex-col gap-6">
      <StickyHeader className="flex w-full flex-wrap items-center gap-3">
        <Avatar team="marketing" size={44} />
        <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <div className="flex items-center gap-2 text-sm text-ink-3">
            <Link to="/apps/$appId/marketing" params={{ appId }} className="hover:text-ink">
              Marketing
            </Link>
            <span>/</span>
          </div>
          <h1 className="m-0 text-[20px] font-semibold tracking-[-0.3px] text-ink">ASO and SEO</h1>
          <span className="text-sm text-ink-3">
            {mkt ? `${mkt.label} · ${mkt.models[0]} · ` : ''}numbers marked est. are estimates
          </span>
        </div>
        <div className="flex rounded-lg border border-border p-0.5">
          {SECTIONS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => jump(id)}
              className="rounded-md px-3 py-1 text-sm font-medium text-ink-2 hover:bg-sunken hover:text-ink"
            >
              {label}
            </button>
          ))}
        </div>
        <Button onClick={() => open.mutate({ appId, path: 'docs/10-marketing' })}>
          <FolderOpen size={13} />
          Open 10-marketing/
        </Button>
      </StickyHeader>

      {!m && <div className="py-10 text-center text-sm text-ink-3">Loading…</div>}
      {m && (
        <>
          <div className="grid w-full grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
            <div className="flex min-w-0 flex-col gap-5">
              <Keywords k={m.keywords} />
              <Listing listing={m.listing} />
            </div>
            <div className="flex flex-col gap-5">
              <Seo seo={m.seo} />
              <Articles articles={m.articles} />
            </div>
          </div>
          <Launch launch={m.launch} />
          <div id="aso-ideas" className="text-xs text-ink-3">
            Ideas live on the{' '}
            <Link to="/apps/$appId/marketing" params={{ appId }} className="text-ink-2 hover:text-ink">
              Marketing tab
            </Link>
            .
          </div>
        </>
      )}
    </div>
  );
}

const Missing = ({ file, who }: { file: string; who: string }) => (
  <div className="px-[18px] py-5 text-xs text-ink-3">
    No <span className="font-mono">{file}</span> yet. {who}
  </div>
);

function Keywords({ k }: { k: MarketingData['keywords'] }) {
  const rows = k?.keywords ?? [];
  return (
    <Box id="aso-aso" data-testid="aso-keywords">
      <PanelHeader
        title="Store keywords"
        count={k ? `aso-keywords.json · ${rows.length} tracked` : undefined}
        actions={
          k?.sources?.length ? <span className="text-xs text-ink-3">Sources: {k.sources.join(', ')}</span> : null
        }
      />
      {!k ? (
        <Missing file="docs/10-marketing/aso-keywords.json" who="The ASO specialist writes it in P7 Store." />
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)_90px_130px_60px_110px] gap-3 border-y border-border bg-bg px-[18px] py-2 text-xs font-medium text-ink-3">
            <span>Keyword</span>
            <span>Volume</span>
            <span>Difficulty</span>
            <span>Rank</span>
            <span>Placed in</span>
          </div>
          {rows.map((r) => {
            const d = Number(r.difficulty ?? 0);
            const skip = /^skip/i.test(r.placedIn ?? '');
            return (
              <div
                key={r.keyword}
                className={cx(
                  'grid grid-cols-[minmax(0,1fr)_90px_130px_60px_110px] items-center gap-3 border-b border-border px-[18px] py-2 text-sm last:border-b-0',
                  skip && 'text-ink-3',
                )}
              >
                <span className={cx('truncate', !skip && 'text-ink')}>{r.keyword}</span>
                <span className="font-mono text-xs text-ink-2">
                  {typeof r.volume === 'number'
                    ? r.volume >= 1000
                      ? `${(r.volume / 1000).toFixed(1)}k`
                      : r.volume
                    : (r.volume ?? '—')}
                  {r.estimate ? ' est.' : ''}
                </span>
                <span className="flex items-center gap-2">
                  <span className="h-1 flex-1 overflow-hidden rounded-full bg-sunken">
                    <span
                      className={cx('block h-full rounded-full', d < 40 ? 'bg-qa' : d < 70 ? 'bg-research' : 'bg-dev')}
                      style={{ width: `${Math.min(100, d)}%` }}
                    />
                  </span>
                  <span className="w-6 text-right font-mono text-xs text-ink-2">{r.difficulty ?? '—'}</span>
                </span>
                <span className="font-mono text-xs text-ink-2">{r.rank ? `#${r.rank}` : '—'}</span>
                <span>{r.placedIn ? <Tag tone={skip ? 'neutral' : 'mkt'}>{r.placedIn}</Tag> : null}</span>
              </div>
            );
          })}
        </>
      )}
    </Box>
  );
}

const FIELDS: { platform: 'apple' | 'google'; key: string; label: string; max: number; mono?: boolean }[] = [
  { platform: 'apple', key: 'name', label: 'App name · App Store', max: 30 },
  { platform: 'apple', key: 'subtitle', label: 'Subtitle · App Store', max: 30 },
  { platform: 'apple', key: 'keywords', label: 'Keywords · App Store', max: 100, mono: true },
  { platform: 'google', key: 'title', label: 'Title · Google Play', max: 30 },
  { platform: 'google', key: 'shortDescription', label: 'Short description · Google Play', max: 80 },
];

function Listing({ listing }: { listing: MarketingData['listing'] }) {
  return (
    <Box data-testid="listing-draft">
      <PanelHeader
        title="Store listing draft"
        actions={<span className="font-mono text-xs text-ink-3">store-listing.json · approved at G7</span>}
      />
      {!listing ? (
        <Missing file="docs/10-marketing/store-listing.json" who="The ASO specialist drafts it in P7 Store." />
      ) : (
        <div className="flex flex-col gap-3 px-[18px] pb-4">
          {FIELDS.filter((f) => listing[f.platform]?.[f.key] !== undefined).map((f) => {
            const v = listing[f.platform]?.[f.key] ?? '';
            const over = v.length > f.max;
            return (
              <div key={`${f.platform}.${f.key}`} className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-ink-2">{f.label}</span>
                  <span
                    className={cx('font-mono', over ? 'text-dev' : v.length === f.max ? 'text-research' : 'text-ink-3')}
                  >
                    {v.length} / {f.max}
                  </span>
                </div>
                <div
                  className={cx(
                    'rounded-lg border bg-bg px-2.5 py-2 text-sm text-ink',
                    over ? 'border-dev' : 'border-border-strong',
                    f.mono && 'font-mono text-xs',
                  )}
                >
                  {v || <span className="text-ink-3">empty</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Box>
  );
}

const SEO_ICON: Record<string, { icon: typeof CircleCheck; tone: string }> = {
  pass: { icon: CircleCheck, tone: 'text-qa' },
  warning: { icon: TriangleAlert, tone: 'text-research' },
  fail: { icon: TriangleAlert, tone: 'text-dev' },
};

function Seo({ seo }: { seo: MarketingData['seo'] }) {
  const score = typeof seo?.score === 'number' ? seo.score : null;
  return (
    <Box id="aso-seo" data-testid="landing-seo">
      <PanelHeader title="Landing page SEO" count={seo?.url} divider />
      {!seo ? (
        <Missing file="docs/10-marketing/seo-audit.json" who="A marketing SEO audit of the landing page writes it." />
      ) : (
        <>
          {score !== null && (
            <div className="flex items-center gap-4 border-b border-border px-[18px] py-3.5">
              <Ring
                segments={[
                  {
                    value: score,
                    color: score >= 80 ? 'var(--color-qa)' : score >= 50 ? 'var(--color-research)' : 'var(--color-dev)',
                  },
                  { value: 100 - score, color: 'var(--color-sunken)' },
                ]}
                size={64}
                stroke={7}
              >
                <span className="text-lg font-semibold text-ink">{score}</span>
              </Ring>
              <div className="flex flex-col gap-0.5">
                <span className="text-md font-semibold text-ink">{score} / 100</span>
                {seo.checkedAt && <span className="text-xs text-ink-3">Checked {seo.checkedAt}</span>}
              </div>
            </div>
          )}
          {(seo.items ?? []).map((i) => {
            const s = SEO_ICON[i.result ?? ''] ?? SEO_ICON.warning!;
            return (
              <div
                key={i.title}
                className="flex items-start gap-2.5 border-b border-border px-[18px] py-2.5 last:border-b-0"
              >
                <s.icon size={14} className={cx('mt-0.5 shrink-0', s.tone)} />
                <div className="flex min-w-0 flex-col">
                  <span className="text-sm text-ink">{i.title}</span>
                  {i.detail && <span className="text-xs text-ink-3">{i.detail}</span>}
                </div>
              </div>
            );
          })}
        </>
      )}
    </Box>
  );
}

function Articles({ articles }: { articles: MarketingData['articles'] }) {
  const appId = useAppId();
  return (
    <Panel>
      <div id="aso-content" />
      <PanelHeader title="SEO articles" count={`seo-articles/ · ${articles.length}`} divider />
      {!articles.length && (
        <Missing file="docs/10-marketing/seo-articles/" who="The content writer adds articles there." />
      )}
      {articles.map((a) => (
        <Link
          key={a.path}
          to="/apps/$appId/docs"
          params={{ appId }}
          search={{ file: a.path }}
          className="flex items-center gap-3 border-b border-border px-[18px] py-2.5 no-underline last:border-b-0 hover:bg-hover"
        >
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm text-ink">{a.title}</span>
            {a.searches && <span className="text-xs text-ink-3">{a.searches}</span>}
          </div>
          <Tag tone={/publish/i.test(a.status) ? 'qa' : /review|draft/i.test(a.status) ? 'research' : 'neutral'}>
            {a.status}
          </Tag>
        </Link>
      ))}
    </Panel>
  );
}

function Launch({ launch }: { launch: MarketingData['launch'] }) {
  const steps = launch?.steps ?? [];
  return (
    <Box id="aso-launch" data-testid="launch-plan">
      <PanelHeader
        title="Launch plan"
        count="launch-plan.json"
        actions={launch?.budget ? <span className="text-xs text-ink-3">{launch.budget}</span> : null}
      />
      {!launch ? (
        <Missing file="docs/10-marketing/launch-plan.json" who="The launch plan is drafted in P7 Store." />
      ) : (
        <div className="grid grid-cols-1 gap-3 px-[18px] pb-4 md:grid-cols-3 xl:grid-cols-5">
          {steps.map((s) => {
            const done = s.status === 'done';
            const active = s.status === 'active';
            const Icon = done ? CircleCheck : active ? CircleDot : Circle;
            return (
              <div
                key={`${s.when}-${s.title}`}
                className={cx(
                  'flex flex-col gap-1 rounded-lg border px-3 py-2.5',
                  active ? 'border-mkt bg-mkt-soft/40' : 'border-border',
                )}
              >
                <span className="flex items-center gap-1.5 font-mono text-xs text-ink-3">
                  <Icon size={12} className={done ? 'text-qa' : active ? 'text-mkt' : ''} />
                  {s.when}
                </span>
                <span className="text-sm font-semibold text-ink">{s.title}</span>
                {s.detail && <span className="text-xs text-ink-3">{s.detail}</span>}
              </div>
            );
          })}
        </div>
      )}
    </Box>
  );
}
