import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { Check, Info, RefreshCw, Sparkles, Star, Tag as TagIcon, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button, Empty, Meter, Modal, PanelHeader, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { type AppRouter, useTRPC } from '../../../lib/trpc';
import { Box, Ring } from './shared';

type NamingView = inferRouterOutputs<AppRouter>['naming']['view'];
type Ranked = NamingView['ranked'][number];
type Tone = 'qa' | 'research' | 'dev' | 'neutral' | 'plan';

const STATUS: Record<string, { label: string; tone: Tone }> = {
  clear: { label: 'clear', tone: 'qa' },
  available: { label: 'free', tone: 'qa' },
  similar: { label: 'similar', tone: 'research' },
  taken: { label: 'taken', tone: 'dev' },
  'not-checked': { label: 'not checked', tone: 'neutral' },
  manual: { label: 'check manually', tone: 'plan' },
};
const TONE_TEXT: Record<Tone, string> = {
  qa: 'border-qa/40 text-qa',
  research: 'border-research/40 text-research',
  dev: 'border-dev/40 text-dev',
  neutral: 'border-border-strong text-ink-3',
  plan: 'border-plan/40 text-plan',
};
const scoreColor = (n: number) =>
  n >= 75 ? 'var(--color-qa)' : n >= 55 ? 'var(--color-plan)' : n >= 40 ? 'var(--color-research)' : 'var(--color-dev)';

type Filter = 'all' | 'shortlist' | 'stores' | 'com';
type Sort = 'score' | 'name' | 'memorability' | 'keywords';
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['shortlist', 'Shortlist'],
  ['stores', 'Clear on both stores'],
  ['com', '.com free'],
];
const SORTS: [Sort, string][] = [
  ['score', 'Final score'],
  ['memorability', 'Memorability'],
  ['keywords', 'Keyword fit'],
  ['name', 'Name'],
];
const BARS: [keyof Ranked['parts'], string][] = [
  ['memorability', 'Memorability'],
  ['pronounceability', 'Pronounceability'],
  ['relevance', 'Relevance'],
  ['distinctiveness', 'Distinctiveness'],
  ['keywords', 'Keyword fit'],
  ['length', 'Length'],
];

const same = (a: string, b: string) =>
  a.toLowerCase().replace(/[^a-z0-9]/g, '') === b.toLowerCase().replace(/[^a-z0-9]/g, '');

export function useNaming(appId: string) {
  const trpc = useTRPC();
  return useQuery({ ...trpc.naming.view.queryOptions({ appId }), refetchInterval: 15_000 });
}

/** Marketing › Name and brand: ranked name candidates with their checks, shortlist, pick, more like this. */
export function NameBrand({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: v } = useNaming(appId);
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('score');
  const [how, setHow] = useState(false);
  const [picking, setPicking] = useState<Ranked | null>(null);
  const [more, setMore] = useState<Ranked | null>(null);
  const [note, setNote] = useState('');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: trpc.naming.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.apps.pathKey() });
  };
  const check = useMutation(
    trpc.naming.check.mutationOptions({
      onSuccess: (r) => {
        toast(r.started ? 'Checking names' : 'Checks are already running', {
          description: 'App Store, Google Play and domains, one request at a time. Results under 24 h old are reused.',
        });
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const shortlist = useMutation(
    trpc.naming.shortlist.mutationOptions({ onSuccess: refresh, onError: (e) => toast.error(e.message) }),
  );
  const pick = useMutation(
    trpc.naming.pick.mutationOptions({
      onSuccess: (r) => {
        toast.success(`The app is now ${r.name}`, {
          description: 'The intake, the app name and the store listing drafts use it.',
        });
        setPicking(null);
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const moreLike = useMutation(
    trpc.naming.more.mutationOptions({
      onSuccess: () => {
        toast.success('The brand namer is on it', { description: 'New names show here; then run the checks.' });
        setMore(null);
        setNote('');
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const setNaming = useMutation(
    trpc.naming.setNaming.mutationOptions({
      onSuccess: (on) => {
        toast(on ? 'Naming is on' : 'Naming skipped', {
          description: on ? 'The brand namer runs in Plan when there is research.' : 'Plan goes on without it.',
        });
        refresh();
        void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const list = useMemo(() => {
    if (!v) return [];
    const sl = v.shortlist;
    const shown = v.ranked.filter((r) => {
      if (filter === 'shortlist') return sl.some((n) => same(n, r.candidate.name));
      if (filter === 'stores') return r.checks?.appStore.status === 'clear' && r.checks?.play.status === 'clear';
      if (filter === 'com') return r.checks?.domains.some((d) => d.tld === 'com' && d.status === 'available');
      return true;
    });
    const by: Record<Sort, (a: Ranked, b: Ranked) => number> = {
      score: (a, b) => b.final - a.final,
      name: (a, b) => a.candidate.name.localeCompare(b.candidate.name),
      memorability: (a, b) => b.parts.memorability - a.parts.memorability || b.final - a.final,
      keywords: (a, b) => b.parts.keywords - a.parts.keywords || b.final - a.final,
    };
    return [...shown].sort(by[sort]);
  }, [v, filter, sort]);

  if (!v) return null;
  const rankOf = (r: Ranked) => v.ranked.indexOf(r) + 1;

  return (
    <Box data-testid="name-brand">
      <PanelHeader
        title="Name and brand"
        count={
          v.exists ? `${v.ranked.length} candidates · docs/10-marketing/names.json` : 'docs/10-marketing/names.json'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {v.picked && (
              <Tag tone="mkt">
                <Check size={11} className="mr-1" />
                Picked: {v.picked}
              </Tag>
            )}
            {v.exists && (
              <Button onClick={() => setHow((x) => !x)} aria-expanded={how}>
                <Info size={13} />
                How the score works
              </Button>
            )}
            {v.exists && (
              <Button onClick={() => check.mutate({ appId })} disabled={v.checking || check.isPending}>
                <RefreshCw size={13} className={v.checking ? 'animate-spin' : undefined} />
                {v.checking ? 'Checking…' : v.unchecked ? `Check ${v.unchecked} new` : 'Check again'}
              </Button>
            )}
            <Button kind="ghost" onClick={() => setNaming.mutate({ appId, on: !v.naming })}>
              {v.naming ? 'Skip naming' : 'Turn naming on'}
            </Button>
          </div>
        }
        divider
      />

      {how && (
        <pre
          className="m-0 whitespace-pre-wrap border-b border-border bg-bg px-[18px] py-3 font-mono text-xs leading-5 text-ink-2"
          data-testid="name-formula"
        >
          {v.formula}
        </pre>
      )}

      {!v.exists ? (
        <Empty
          title={v.naming ? 'No names yet' : 'Naming is off for this app'}
          body={
            v.naming
              ? 'After you approve G2, the brand namer reads the research (competitors, audience, SWOT) and suggests 10 to 15 names beside the PM. A script then checks the stores, domains and keyword fit with no tokens.'
              : 'Turn it on and the brand namer runs in Plan when the research verdict is there.'
          }
        />
      ) : (
        <div className="flex flex-col gap-4 px-[18px] pb-[18px] pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-border p-0.5" role="tablist" aria-label="Filter names">
              {FILTERS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={filter === id}
                  onClick={() => setFilter(id)}
                  className={cx(
                    'rounded-md px-3 py-1 text-sm font-medium',
                    filter === id ? 'bg-sunken text-ink' : 'text-ink-2 hover:text-ink',
                  )}
                >
                  {label}
                  {id === 'shortlist' && v.shortlist.length > 0 && (
                    <span className="ml-1 text-ink-3">{v.shortlist.length}</span>
                  )}
                </button>
              ))}
            </div>
            <label className="ml-auto flex items-center gap-2 text-sm text-ink-2">
              Sort
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as Sort)}
                className="h-8 rounded-lg border border-border-strong bg-surface px-2 text-sm text-ink outline-none focus:border-plan"
              >
                {SORTS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {v.keywords.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
              <TagIcon size={12} />
              Keywords from the research:
              {v.keywords.slice(0, 12).map((k) => (
                <Tag key={k}>{k}</Tag>
              ))}
            </div>
          )}
          {list.length === 0 && <div className="py-6 text-center text-sm text-ink-3">No names match this filter.</div>}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
            {list.map((r) => (
              <NameCard
                key={r.candidate.name}
                r={r}
                rank={rankOf(r)}
                picked={!!v.picked && same(v.picked, r.candidate.name)}
                listed={v.shortlist.some((n) => same(n, r.candidate.name))}
                busy={!!v.agent}
                onShortlist={(on) => shortlist.mutate({ appId, name: r.candidate.name, on })}
                onPick={() => setPicking(r)}
                onMore={() => setMore(r)}
              />
            ))}
          </div>
          <Extras v={v} />
        </div>
      )}

      <Modal
        open={!!picking}
        onClose={() => setPicking(null)}
        title={picking ? `Name the app ${picking.candidate.name}?` : ''}
        sub={`Today it is ${v.appName}.`}
        width={520}
        footer={
          <>
            <Button
              kind="primary"
              disabled={pick.isPending}
              onClick={() => picking && pick.mutate({ appId, name: picking.candidate.name })}
            >
              <Check size={14} />
              Pick this name
            </Button>
            <Button kind="ghost" onClick={() => setPicking(null)}>
              Cancel
            </Button>
          </>
        }
      >
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm text-ink-2">
          <li>Sets the app's display name in Shipwright.</li>
          <li>Writes it into docs/00-intake.md (front matter name and title).</li>
          <li>The store listing and ASO drafts in P7 use it, with its tagline and positioning.</li>
        </ul>
        {picking?.capped && (
          <p className="mb-0 mt-3 flex items-center gap-1.5 text-sm text-dev">
            <TriangleAlert size={13} />
            Score capped: {picking.capped}.
          </p>
        )}
      </Modal>

      <Modal
        open={!!more}
        onClose={() => setMore(null)}
        title={more ? `More names like ${more.candidate.name}` : ''}
        sub="The brand namer adds 5 names in this spirit to names.json. It runs one short session."
        width={560}
        footer={
          <>
            <Button
              kind="primary"
              disabled={moreLike.isPending}
              onClick={() => more && moreLike.mutate({ appId, like: more.candidate.name, note: note.trim() || null })}
            >
              <Sparkles size={14} />
              Generate more like this
            </Button>
            <Button kind="ghost" onClick={() => setMore(null)}>
              Cancel
            </Button>
          </>
        }
      >
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          maxLength={1000}
          placeholder="Optional note: shorter, softer, no 'ly' endings…"
          className="w-full resize-y rounded-lg border border-border-strong bg-surface px-2.5 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-plan"
        />
      </Modal>
    </Box>
  );
}

function Badge({
  label,
  status,
  href,
  title,
}: {
  label: string;
  status: string;
  href?: string;
  title?: string | null;
}) {
  const s = STATUS[status] ?? STATUS['not-checked']!;
  const body = (
    <>
      <span className="text-ink-2">{label}</span>
      <span className="font-medium">{s.label}</span>
    </>
  );
  const cls = cx(
    'inline-flex items-center gap-1 rounded-md border bg-surface px-1.5 py-0.5 text-xs no-underline',
    TONE_TEXT[s.tone],
  );
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className={cx(cls, 'hover:bg-sunken')} title={title ?? undefined}>
      {body}
    </a>
  ) : (
    <span className={cls} title={title ?? undefined}>
      {body}
    </span>
  );
}

function NameCard({
  r,
  rank,
  picked,
  listed,
  busy,
  onShortlist,
  onPick,
  onMore,
}: {
  r: Ranked;
  rank: number;
  picked: boolean;
  listed: boolean;
  busy: boolean;
  onShortlist: (on: boolean) => void;
  onPick: () => void;
  onMore: () => void;
}) {
  const c = r.candidate;
  const k = r.checks;
  const hits = [...(k?.appStore.hits ?? []), ...(k?.play.hits ?? [])].map((h) => h.title);
  return (
    <article
      className={cx(
        'flex min-w-0 flex-col gap-3 rounded-xl border bg-surface p-4',
        picked ? 'border-mkt' : 'border-border',
      )}
      data-testid="name-card"
      data-name={c.name}
    >
      <header className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-ink-3">#{rank}</span>
            <h3 className="m-0 truncate text-lg font-semibold tracking-[-0.2px] text-ink">{c.name}</h3>
            {picked && <Tag tone="mkt">picked</Tag>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Tag>{c.style}</Tag>
            {c.likeOf && <Tag tone="outline">like {c.likeOf}</Tag>}
            {!k && <Tag tone="research">not checked yet</Tag>}
          </div>
          {c.tagline && <p className="m-0 text-sm italic text-ink">“{c.tagline}”</p>}
        </div>
        <Ring
          size={58}
          stroke={6}
          segments={[
            { value: r.final, color: scoreColor(r.final) },
            { value: 100 - r.final, color: 'transparent' },
          ]}
        >
          <span className="text-md font-semibold tabular-nums text-ink" data-testid="name-score">
            {r.final}
          </span>
        </Ring>
      </header>

      {c.positioning && <p className="m-0 text-xs leading-4 text-ink-2">{c.positioning}</p>}

      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
        {BARS.map(([p, label]) => (
          <div key={p} className="flex flex-col gap-0.5">
            <div className="flex items-baseline justify-between text-2xs text-ink-3">
              <span>{label}</span>
              <span className="tabular-nums">{r.parts[p]}</span>
            </div>
            <Meter pct={r.parts[p] * 10} tone="plan" />
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-1.5" data-testid="name-badges">
        <Badge
          label="App Store"
          status={k?.appStore.status ?? 'not-checked'}
          href={k?.appStore.link}
          title={k?.appStore.note}
        />
        <Badge label="Google Play" status={k?.play.status ?? 'not-checked'} href={k?.play.link} title={k?.play.note} />
        {(k?.domains ?? []).map((d) => (
          <Badge
            key={d.tld}
            label={`.${d.tld}`}
            status={d.status}
            href={d.link}
            title={`${d.domain}: ${d.note ?? d.status}`}
          />
        ))}
        <Badge
          label="US trademark"
          status={k?.trademark.status ?? 'not-checked'}
          href={k?.trademark.links[0]?.url}
          title={
            k?.trademark.hits?.length
              ? `USPTO: ${k.trademark.hits.map((h) => `${h.mark}${h.owner ? ` (${h.owner})` : ''}`).join(' · ')}`
              : (k?.trademark.note ?? 'USPTO search; EUIPO and WIPO are links under "Why this name"')
          }
        />
      </div>

      {(hits.length > 0 || k?.competitor || r.capped) && (
        <div className="flex flex-col gap-1 text-xs text-research">
          {k?.competitor && (
            <span className="flex items-center gap-1">
              <TriangleAlert size={12} />
              Close to the competitor {k.competitor}
            </span>
          )}
          {hits.length > 0 && <span className="truncate">On the stores: {hits.slice(0, 3).join(' · ')}</span>}
          {r.capped && <span className="text-dev">Score capped: {r.capped}</span>}
        </div>
      )}

      {k && k.keywords.matched.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {k.keywords.matched.map((m) => (
            <Tag key={m} tone={k.keywords.inName.includes(m) ? 'mkt' : 'neutral'}>
              {m}
            </Tag>
          ))}
        </div>
      )}

      {c.rationale && (
        <details className="text-xs text-ink-2">
          <summary className="cursor-pointer text-ink-3 hover:text-ink">Why this name</summary>
          <p className="mb-0 mt-1 leading-4">{c.rationale}</p>
          {k && (
            <p className="mb-0 mt-1.5 flex flex-wrap gap-x-2 text-ink-3">
              {k.trademark.links.map((l) => (
                <a key={l.label} href={l.url} target="_blank" rel="noreferrer" className="text-plan">
                  {l.label}
                </a>
              ))}
              {k.social.map((s) => (
                <a key={s.url} href={s.url} target="_blank" rel="noreferrer" className="text-plan">
                  {s.label}
                </a>
              ))}
            </p>
          )}
        </details>
      )}

      <footer className="mt-auto flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <Button kind="primary" onClick={onPick} disabled={picked}>
          <Check size={13} />
          {picked ? 'Picked' : 'Pick this name'}
        </Button>
        <Button onClick={() => onShortlist(!listed)} aria-pressed={listed}>
          <Star size={13} className={listed ? 'fill-current text-mkt' : undefined} />
          {listed ? 'Shortlisted' : 'Shortlist'}
        </Button>
        <Button kind="ghost" onClick={onMore} disabled={busy} title={busy ? 'The brand namer is working' : undefined}>
          <Sparkles size={13} />
          More like this
        </Button>
      </footer>
    </article>
  );
}

function Extras({ v }: { v: NamingView }) {
  if (!v.palettes.length && !v.iconBrief) return null;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="brand-extras">
      {v.palettes.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl border border-border bg-bg p-4">
          <span className="text-md font-semibold text-ink">Colour palettes</span>
          {v.palettes.map((p) => (
            <div key={p.name} className="flex items-center gap-3">
              <div className="flex overflow-hidden rounded-md border border-border">
                {p.colors.map((c) => (
                  <span key={c} className="h-7 w-8" style={{ background: c }} title={c} />
                ))}
              </div>
              <div className="flex min-w-0 flex-col">
                <span className="text-sm font-medium text-ink">{p.name}</span>
                <span className="truncate text-xs text-ink-3">{p.mood}</span>
              </div>
            </div>
          ))}
        </div>
      )}
      {v.iconBrief && (
        <div className="flex flex-col gap-2 rounded-xl border border-border bg-bg p-4">
          <span className="text-md font-semibold text-ink">Icon concept</span>
          <p className="m-0 text-sm leading-5 text-ink-2">{v.iconBrief}</p>
        </div>
      )}
    </div>
  );
}

/** The top three names as a suggestion (the G3 card), with a link to Marketing. */
export function NameSuggestion({ appId }: { appId: string }) {
  const { data: v } = useNaming(appId);
  if (!v?.exists || !v.ranked.length) return null;
  return (
    <div
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-bg px-3 py-2.5"
      data-testid="name-suggestion"
    >
      <span className="text-xs font-medium text-ink-2">
        {v.picked ? `Name picked: ${v.picked}` : 'Suggested names (from the research)'}
      </span>
      {!v.picked &&
        v.ranked.slice(0, 3).map((r) => (
          <div key={r.candidate.name} className="flex items-center gap-2 text-sm">
            <span className="font-semibold tabular-nums" style={{ color: scoreColor(r.final) }}>
              {r.final}
            </span>
            <span className="font-medium text-ink">{r.candidate.name}</span>
            <span className="truncate text-xs text-ink-3">{r.candidate.tagline}</span>
          </div>
        ))}
      <Link to="/apps/$appId/marketing" params={{ appId }} className="text-xs text-plan">
        {v.picked ? 'Name and brand' : 'Compare and pick in Marketing'}
      </Link>
    </div>
  );
}
