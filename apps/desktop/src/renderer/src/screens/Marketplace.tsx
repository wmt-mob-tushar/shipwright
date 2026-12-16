/**
 * 08 Marketplace (Pencil Spco8): every agent and skill Shipwright can give a crew — built in, the team library,
 * shared (made or installed here), personal (~/.claude/skills, read only) — plus the open registry skills.sh.
 * Install copies a skill into the shared folder (every app) or into one app. Data: `market.*` (main/crewapi.ts).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { Bot, ExternalLink, FileText, Folder, Plus, Search, ShieldAlert, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button, Empty, Heading, inputCls, Select, Tag } from '../components/ui';
import { cx } from '../lib/format';
import { type AppRouter, useTRPC } from '../lib/trpc';
import { ConnectorsTab } from './Connectors';
import { isLearnedTab, LearnedTab } from './Learned';

type Out = inferRouterOutputs<AppRouter>;
type Item = Out['market']['list'][number];
type Remote = Out['market']['remote']['items'][number];
type Sel = { type: 'local'; item: Item } | { type: 'remote'; item: Remote };

const SOURCES = [
  ['built-in', 'Built in'],
  ['team', 'Team library'],
  ['shared', 'Shared'],
  ['claude', 'Personal'],
] as const;
const SOURCE_LABEL = Object.fromEntries(SOURCES) as Record<string, string>;

const fmtInstalls = (n: number | null | undefined) =>
  n == null ? '' : n >= 1_000_000 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

function useDebounced<T>(v: T, ms: number): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const id = setTimeout(() => setD(v), ms);
    return () => clearTimeout(id);
  }, [v, ms]);
  return d;
}

export function Marketplace() {
  const trpc = useTRPC();
  const { data: items = [], isLoading } = useQuery(trpc.market.list.queryOptions());
  // ?tab=learned&item=skill:<name> (from a "Rivet learned…" notification) opens the Learned tab on that item.
  const search = useRouterState({ select: (s) => s.location.search as { tab?: string; item?: string } });
  const [tab, setTab] = useState<'discover' | 'installed' | 'library' | 'drafts' | 'learned' | 'connectors'>(
    search.tab === 'learned' ? 'learned' : search.tab === 'connectors' ? 'connectors' : 'discover',
  );
  useEffect(() => {
    if (search.tab === 'learned' || search.tab === 'connectors') setTab(search.tab);
  }, [search.tab]);
  const { data: learned = [] } = useQuery(trpc.learned.list.queryOptions());
  const toReview = learned.filter((i) => isLearnedTab(i) && i.status === 'draft').length;
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'all' | 'agent' | 'skill'>('all');
  const [sources, setSources] = useState<string[]>([]);
  const [sel, setSel] = useState<Sel | null>(null);
  const dq = useDebounced(q.trim(), 350);
  const remote = useQuery({
    ...trpc.market.remote.queryOptions({ q: dq }),
    enabled: tab === 'discover' && dq.length >= 2 && kind !== 'agent',
    staleTime: 60_000,
  });

  const counts = {
    installed: items.filter((i) => i.apps.length || i.origin).length,
    library: items.filter((i) => i.source === 'shared' && i.status === 'published').length,
    drafts: items.filter((i) => i.source === 'shared' && i.status === 'draft').length,
  };
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return items
      .filter((i) =>
        tab === 'installed'
          ? i.apps.length || i.origin
          : tab === 'library'
            ? i.source === 'shared' && i.status === 'published'
            : tab === 'drafts'
              ? i.source === 'shared' && i.status === 'draft'
              : true,
      )
      .filter((i) => kind === 'all' || i.kind === kind)
      .filter((i) => !sources.length || sources.includes(i.source))
      .filter((i) => words.every((w) => `${i.name} ${i.description} ${i.team}`.toLowerCase().includes(w)));
  }, [items, tab, kind, sources, q]);
  const byKind = (k: 'agent' | 'skill') => items.filter((i) => i.kind === k).length;
  const bySource = (s: string) => items.filter((i) => i.source === s).length;
  const active = sel ?? (shown[0] ? { type: 'local' as const, item: shown[0] } : null);

  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      <Heading
        title="Marketplace"
        sub="Install, create and share agents and skills: your team library, what you made here, your own skills and skills.sh"
        actions={
          <>
            <Link to="/marketplace/new-skill">
              <Button size="md">
                <Plus size={14} /> New skill
              </Button>
            </Link>
            <Link to="/marketplace/new-agent">
              <Button kind="primary" size="md">
                <Plus size={14} /> New agent
              </Button>
            </Link>
          </>
        }
        sticky
      >
        <div className="flex flex-wrap items-center gap-3 pb-3">
          <div className="flex gap-0.5 rounded-lg bg-sunken p-0.5">
            {(
              [
                ['discover', 'Discover'],
                ['installed', `Installed ${counts.installed}`],
                ['library', `My library ${counts.library}`],
                ['drafts', `Drafts ${counts.drafts}`],
                ['learned', `Learned${toReview ? ` · ${toReview} to review` : ''}`],
                ['connectors', 'Connectors'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={cx(
                  'whitespace-nowrap rounded-sm px-3 py-[5px] font-medium text-sm',
                  tab === id ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="relative min-w-[260px] flex-1">
            <Search size={14} className="-translate-y-1/2 absolute top-1/2 left-2.5 text-ink-3" />
            <input
              aria-label={tab === 'connectors' ? 'Search connectors' : 'Search agents and skills'}
              className={cx(inputCls, 'w-full pl-8')}
              placeholder={
                tab === 'connectors'
                  ? 'Search connectors'
                  : `Search ${items.length} agents and skills${tab === 'discover' ? ', and skills.sh' : ''}`
              }
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        </div>
      </Heading>

      {tab === 'learned' ? (
        <LearnedTab focus={search.item ?? null} q={q} />
      ) : tab === 'connectors' ? (
        <ConnectorsTab q={q} />
      ) : (
        <div className="flex flex-col items-start gap-5 @min-[900px]:flex-row">
          {/* Filters */}
          <aside className="flex w-full shrink-0 flex-col gap-4 @min-[900px]:sticky @min-[900px]:top-[calc(var(--sticky-h,0px)_+_16px)] @min-[900px]:max-h-[calc(100vh_-_56px_-_var(--sticky-h,0px)_-_40px)] @min-[900px]:w-[200px] @min-[900px]:overflow-y-auto">
            <FilterGroup title="Type">
              {(
                [
                  ['all', 'All', items.length],
                  ['agent', 'Agents', byKind('agent')],
                  ['skill', 'Skills', byKind('skill')],
                ] as const
              ).map(([id, label, n]) => (
                <FilterRow key={id} active={kind === id} label={label} n={n} onClick={() => setKind(id)} />
              ))}
            </FilterGroup>
            <FilterGroup title="Source">
              {SOURCES.map(([id, label]) => (
                <FilterRow
                  key={id}
                  active={sources.includes(id)}
                  label={label}
                  n={bySource(id)}
                  onClick={() => setSources((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))}
                />
              ))}
            </FilterGroup>
            <div className="flex gap-2 rounded-lg bg-research-soft px-3 py-2.5 text-research text-xs">
              <ShieldAlert size={14} className="mt-px shrink-0" />
              <span>
                skills.sh items come from public repos and run with your CLI permissions. Read the source before
                installing; Shipwright copies files only and never runs a skill's scripts.
              </span>
            </div>
          </aside>

          {/* Cards */}
          <div className="@container/cards flex w-full min-w-0 flex-1 flex-col gap-4">
            {tab === 'discover' && dq.length >= 2 && kind !== 'agent' && (
              <RemoteResults
                q={dq}
                loading={remote.isFetching}
                data={remote.data}
                onPick={(r) => setSel({ type: 'remote', item: r })}
                selected={active?.type === 'remote' ? active.item.id : null}
              />
            )}
            {isLoading ? (
              <div className="text-ink-3 text-sm">Loading…</div>
            ) : shown.length === 0 ? (
              <Empty
                title={
                  tab === 'drafts' ? 'No drafts' : tab === 'library' ? 'Nothing published here yet' : 'Nothing matches'
                }
                body={
                  tab === 'drafts' || tab === 'library'
                    ? 'Agents and skills you create here are saved to the shared folder, as drafts until you publish them.'
                    : 'Try another word, or search skills.sh from Discover.'
                }
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 @min-[560px]/cards:grid-cols-2" data-testid="market-cards">
                {shown.slice(0, 60).map((i) => (
                  <ItemCard
                    key={`${i.kind}:${i.source}:${i.path || i.name}`}
                    item={i}
                    active={active?.type === 'local' && active.item === i}
                    onClick={() => setSel({ type: 'local', item: i })}
                  />
                ))}
              </div>
            )}
            {shown.length > 60 && (
              <div className="text-ink-3 text-xs">{shown.length - 60} more: narrow the search.</div>
            )}
          </div>

          {/* Detail */}
          <aside className="w-full shrink-0 @min-[900px]:sticky @min-[900px]:top-[calc(var(--sticky-h,0px)_+_16px)] @min-[900px]:max-h-[calc(100vh_-_56px_-_var(--sticky-h,0px)_-_40px)] @min-[900px]:overflow-y-auto @min-[900px]:w-[300px] @min-[1100px]:w-[340px]">
            {active ? <DetailPanel sel={active} /> : null}
          </aside>
        </div>
      )}
    </div>
  );
}

function FilterGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="px-2 pb-1 font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">{title}</div>
      {children}
    </div>
  );
}

function FilterRow({ active, label, n, onClick }: { active: boolean; label: string; n: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        'flex items-center justify-between rounded-md px-2 py-[5px] text-left text-sm',
        active ? 'bg-sunken font-medium text-ink' : 'text-ink-2 hover:bg-sunken/60',
      )}
    >
      {label}
      <span className="text-ink-3 text-xs tabular-nums">{n}</span>
    </button>
  );
}

function ItemCard({ item: i, active, onClick }: { item: Item; active: boolean; onClick: () => void }) {
  const meta = [
    SOURCE_LABEL[i.source] ?? i.source,
    i.origin?.repo ? i.origin.repo : null,
    i.version ? `v${i.version}` : null,
    i.apps.length ? `${i.apps.length} ${i.apps.length === 1 ? 'app' : 'apps'}` : null,
  ].filter(Boolean);
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        'flex min-w-0 flex-col gap-2 rounded-xl border bg-surface p-[14px] text-left',
        active ? 'border-plan' : 'border-border hover:border-border-strong',
      )}
    >
      <div className="flex items-center gap-2">
        {i.kind === 'agent' ? <Bot size={15} className="text-ink-2" /> : <FileText size={15} className="text-ink-2" />}
        <span className="min-w-0 flex-1 truncate font-mono font-semibold text-ink text-sm">{i.name}</span>
        {i.status === 'draft' && <Tag tone="research">Draft</Tag>}
      </div>
      <div className="flex flex-wrap gap-1">
        <Tag tone={i.kind === 'agent' ? 'plan' : 'neutral'}>{i.kind === 'agent' ? 'Agent' : 'Skill'}</Tag>
        <Tag tone="outline">{i.team}</Tag>
      </div>
      <div className="line-clamp-2 text-ink-2 text-xs">{i.description || 'No description'}</div>
      <div className="flex items-center justify-between gap-2 text-2xs text-ink-3">
        <span className="truncate">{meta.join(' · ')}</span>
        {(i.apps.length > 0 || i.origin) && <Tag tone="qa">Installed</Tag>}
      </div>
    </button>
  );
}

function RemoteResults({
  q,
  loading,
  data,
  onPick,
  selected,
}: {
  q: string;
  loading: boolean;
  data: Out['market']['remote'] | undefined;
  onPick: (r: Remote) => void;
  selected: string | null;
}) {
  return (
    <section data-testid="skills-sh" className="overflow-hidden rounded-xl border border-border bg-surface">
      <header className="flex items-center justify-between gap-3 border-border border-b px-[14px] py-2.5">
        <span className="font-semibold text-ink text-sm">skills.sh · “{q}”</span>
        <a
          href={`https://skills.sh/?q=${encodeURIComponent(q)}`}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-1 text-plan text-xs"
        >
          Open skills.sh <ExternalLink size={12} />
        </a>
      </header>
      {loading && !data ? (
        <div className="px-[14px] py-3 text-ink-3 text-sm">Searching skills.sh…</div>
      ) : data && !data.ok ? (
        <div data-testid="skills-sh-offline" className="px-[14px] py-3 text-ink-2 text-sm">
          skills.sh is not reachable ({data.error}). Only your own libraries are listed below.
        </div>
      ) : !data?.items.length ? (
        <div className="px-[14px] py-3 text-ink-3 text-sm">No skills.sh results.</div>
      ) : (
        data.items.slice(0, 8).map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onPick(r)}
            className={cx(
              'flex w-full items-center gap-3 border-border border-b px-[14px] py-2 text-left last:border-b-0',
              selected === r.id ? 'bg-sunken' : 'hover:bg-bg',
            )}
          >
            <FileText size={14} className="shrink-0 text-ink-3" />
            <span className="min-w-0 flex-1 truncate font-mono text-ink text-sm">{r.name}</span>
            <span className="truncate text-ink-3 text-xs">{r.source}</span>
            <Tag tone="outline">{fmtInstalls(r.installs)} installs</Tag>
          </button>
        ))
      )}
    </section>
  );
}

function InstallTargets({
  onInstall,
  busy,
  kind,
}: {
  onInstall: (target: string) => void;
  busy: boolean;
  kind: string;
}) {
  const trpc = useTRPC();
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const [target, setTarget] = useState('shared');
  return (
    <div className="flex items-center gap-2">
      <Select
        aria-label="Install into"
        wrapClassName="min-w-0 flex-1"
        value={target}
        onChange={(e) => setTarget(e.target.value)}
      >
        {kind === 'skill' && <option value="shared">Every app (shared folder)</option>}
        {apps.map((a) => (
          <option key={a.id} value={a.id}>
            Only {a.name}
          </option>
        ))}
      </Select>
      <Button
        kind="primary"
        disabled={busy || (kind !== 'skill' && target === 'shared')}
        onClick={() => onInstall(target)}
      >
        Install
      </Button>
    </div>
  );
}

function DetailPanel({ sel }: { sel: Sel }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const install = useMutation(
    trpc.market.install.mutationOptions({
      onSuccess: (r) => (r.ok ? toast.success(r.message) : toast.error(r.message)),
      onError: (e) => toast.error(e.message),
      onSettled: () => void qc.invalidateQueries({ queryKey: trpc.market.pathKey() }),
    }),
  );
  const local = sel.type === 'local' ? sel.item : null;
  const { data: detail } = useQuery({
    ...trpc.market.item.queryOptions({
      kind: local?.kind ?? 'skill',
      name: local?.name ?? '',
      source: local?.source ?? '',
    }),
    enabled: !!local,
  });

  if (sel.type === 'remote') {
    const r = sel.item;
    return (
      <section
        data-testid="market-detail"
        className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4"
      >
        <div className="flex items-center gap-2.5">
          <Avatar team="rivet" size={40} />
          <div className="min-w-0">
            <div className="truncate font-mono font-semibold text-ink">{r.name}</div>
            <div className="text-ink-3 text-xs">Skill · skills.sh · {fmtInstalls(r.installs)} installs</div>
          </div>
        </div>
        <div className="text-ink-2 text-xs">
          From <span className="font-mono">github.com/{r.source}</span>. Installing clones the repo with hooks off,
          checks the SKILL.md front matter and copies only this skill's folder.
        </div>
        <InstallTargets
          kind="skill"
          busy={install.isPending}
          onInstall={(target) => install.mutate({ target, item: { from: 'skills.sh', ...r } })}
        />
        <a href={r.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-plan text-xs">
          View source on skills.sh <ExternalLink size={12} />
        </a>
      </section>
    );
  }

  const i = sel.item;
  const passed = detail?.results.filter((x) => x.pass).length ?? 0;
  return (
    <section data-testid="market-detail" className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
      <div className="flex items-center gap-2.5">
        <Avatar
          team={
            ['product', 'design', 'qa', 'mobile', 'backend', 'devops', 'marketing'].includes(i.team) ? i.team : 'rivet'
          }
          size={40}
        />
        <div className="min-w-0">
          <div className="truncate font-mono font-semibold text-ink">{i.name}</div>
          <div className="text-ink-3 text-xs">
            {i.kind === 'agent' ? 'Agent' : 'Skill'} · {SOURCE_LABEL[i.source] ?? i.source}
            {i.version ? ` · v${i.version}` : ''}
            {i.origin?.installs != null ? ` · ${fmtInstalls(i.origin.installs)} installs` : ''}
          </div>
        </div>
      </div>
      <div className="text-ink-2 text-sm">{i.description || 'No description'}</div>
      {i.origin?.repo && (
        <div className="text-ink-3 text-xs">
          Source: <span className="font-mono">github.com/{i.origin.repo}</span>
        </div>
      )}
      {i.source === 'shared' && i.status === 'draft' ? (
        <Link to={i.kind === 'skill' ? '/marketplace/new-skill' : '/marketplace/new-agent'} search={{ name: i.name }}>
          <Button kind="primary" className="w-full justify-center">
            <Sparkles size={13} /> Edit draft
          </Button>
        </Link>
      ) : (
        <InstallTargets
          kind={i.kind}
          busy={install.isPending}
          onInstall={(target) =>
            install.mutate({ target, item: { from: 'catalog', kind: i.kind, name: i.name, source: i.source } })
          }
        />
      )}
      {i.apps.length > 0 && <div className="text-ink-3 text-xs">In {i.apps.join(', ')}</div>}

      {detail && detail.files.length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">What's inside</div>
          {detail.files.slice(0, 12).map((f) => (
            <div key={f.path} className="flex items-center gap-1.5 font-mono text-ink-2 text-xs">
              {f.dir ? <Folder size={12} className="text-ink-3" /> : <FileText size={12} className="text-ink-3" />}
              {f.path}
            </div>
          ))}
          {detail.cases.length > 0 && (
            <div className="text-ink-3 text-xs">
              evals · {detail.cases.length} cases
              {detail.results.length ? ` · ${passed} of ${detail.results.length} pass` : ''}
            </div>
          )}
        </div>
      )}
      {detail?.text && (
        <pre className="max-h-[260px] overflow-auto whitespace-pre-wrap rounded-lg bg-sunken p-2.5 font-mono text-2xs text-ink-2">
          {detail.text.slice(0, 2400)}
        </pre>
      )}
      {i.source === 'claude' && (
        <div className="text-2xs text-ink-3">Personal skills are read only here; installing copies them.</div>
      )}
    </section>
  );
}
