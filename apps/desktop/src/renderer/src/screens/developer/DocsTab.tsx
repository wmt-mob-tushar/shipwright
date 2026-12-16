import { useMutation, useQuery } from '@tanstack/react-query';
import { BookOpen, ExternalLink, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { DocEntry, DocGroup } from '../../../../main/devdocs';
import { Button, inputCls, Panel, PanelHeader, Tag } from '../../components/ui';
import { cx, fmtAgo } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { MarkdownView, resolveDoc } from '../app/documents/markdown';
import { Mermaid } from './Mermaid';

/** Where the reader is: a doc, optionally a heading anchor; `nonce` re-scrolls when the same target is asked again. */
export interface DocTarget {
  path: string;
  slug?: string;
  nonce?: number;
}

export const DEFAULT_DOC = 'docs/build/architecture/overview.md';
const GROUP_ORDER: DocGroup[] = ['Architecture', 'Build', 'Research', 'Other'];
/** A repo source path in inline code or a link: opens in the read-only viewer. */
const SOURCE = /^(?:apps|packages)\/[\w./@-]+\.(?:tsx?|json|css|mjs|cjs|js)$/;

/**
 * Developer · Docs: Shipwright's own docs/ folder (architecture set first, then build, research, the rest) with a left
 * index, full-text search, the shared markdown renderer (Mermaid diagrams drawn in the theme), links between docs, and
 * source paths that open in the read-only code viewer. Files come from the path-guarded `dev.docs` / `dev.doc`.
 */
export function DocsTab({
  target,
  onTarget,
  onOpenFile,
}: {
  target: DocTarget | null;
  onTarget: (t: DocTarget) => void;
  onOpenFile: (path: string) => void;
}) {
  const trpc = useTRPC();
  const index = useQuery(trpc.dev.docs.queryOptions());
  const docs = index.data ?? [];
  const paths = useMemo(() => docs.map((d) => d.path), [docs]);
  const current = target?.path ?? (paths.includes(DEFAULT_DOC) ? DEFAULT_DOC : (paths[0] ?? null));
  const doc = useQuery({
    ...trpc.dev.doc.queryOptions({ path: current ?? '' }),
    enabled: !!current,
    retry: false,
  });
  const [q, setQ] = useState('');
  const query = q.trim();
  const search = useQuery({
    ...trpc.dev.docSearch.queryOptions({ q: query }),
    enabled: query.length >= 2,
    placeholderData: (prev) => prev,
  });
  const open = useMutation(trpc.dev.openDoc.mutationOptions({ onError: (e) => toast.error(e.message) }));

  // Scroll to the asked-for heading once the doc is on screen (top of the reader otherwise).
  const reader = useRef<HTMLDivElement>(null);
  const slug = target?.slug;
  const nonce = target?.nonce;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the text arrives or the target is asked again
  useEffect(() => {
    if (!doc.data) return;
    const el = slug ? document.getElementById(slug) : null;
    if (el) {
      el.scrollIntoView({ block: 'start' });
      el.animate?.([{ backgroundColor: 'var(--color-plan-soft)' }, { backgroundColor: 'transparent' }], {
        duration: 1600,
        easing: 'ease-out',
      });
      return;
    }
    reader.current?.scrollIntoView({ block: 'start' });
  }, [doc.data?.path, doc.data?.text, slug, nonce]);

  // Keep the open doc visible in the index (its own scroll box only).
  const nav = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the open doc or the list changes
  useEffect(() => {
    const box = nav.current;
    const item = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !item) return;
    const top = item.offsetTop; // nav is the offsetParent (relative)
    if (top < box.scrollTop || top + item.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = Math.max(0, top - 48);
  }, [current, docs.length]);

  const go = (path: string, s?: string) => onTarget({ path, slug: s, nonce: Date.now() });
  const resolve = (t: string) => {
    if (!current) return null;
    const hit = resolveDoc(t, current, paths);
    if (hit) return hit;
    // A link to a source file (../../apps/desktop/src/main/x.ts): the code viewer.
    const dir = current.split('/').slice(0, -1);
    for (const seg of t.replace(/[?#].*$/, '').split('/')) {
      if (seg === '..') dir.pop();
      else if (seg && seg !== '.') dir.push(seg);
    }
    const rel = dir.join('/');
    return SOURCE.test(rel) ? `code:${rel}` : null;
  };
  const onOpen = (p: string) => (p.startsWith('code:') ? onOpenFile(p.slice(5)) : go(p));

  const entry = docs.find((d) => d.path === current) ?? null;
  const grouped = GROUP_ORDER.map((g) => ({ group: g, docs: docs.filter((d) => d.group === g) })).filter(
    (g) => g.docs.length,
  );

  return (
    <div className="grid grid-cols-[280px_minmax(0,1fr)] items-start gap-4" data-testid="docs-tab">
      <Panel className="sticky top-[calc(var(--sticky-h,0px)+16px)] flex max-h-[calc(100vh-var(--sticky-h,0px)-120px)] flex-col">
        <div className="border-b border-border p-3">
          <label className="relative block">
            <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input
              aria-label="Search docs"
              placeholder="Search docs"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className={cx(inputCls, 'w-full pl-7')}
            />
          </label>
        </div>
        <nav
          ref={nav}
          className="relative flex min-h-0 flex-col overflow-auto p-2"
          data-testid="docs-index"
          aria-label="Docs"
        >
          {query.length >= 2 ? (
            <SearchResults
              loading={search.isFetching && !search.data}
              hits={search.data ?? []}
              onPick={(h) => go(h.path, h.slug)}
            />
          ) : index.error ? (
            <div className="p-2 text-sm text-dev">{index.error.message}</div>
          ) : (
            grouped.map((g) => (
              <div key={g.group} className="mb-2">
                <div className="px-2 pt-1 pb-1 text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">
                  {g.group}
                </div>
                {g.docs.map((d) => (
                  <IndexItem key={d.path} doc={d} on={d.path === current} onPick={go} />
                ))}
              </div>
            ))
          )}
        </nav>
      </Panel>

      <div ref={reader} className="scroll-mt-[calc(var(--sticky-h,0px)+16px)]">
        <Panel>
          <PanelHeader
            divider
            title={
              <span className="flex items-center gap-2">
                <BookOpen size={15} className="text-ink-3" />
                {entry?.title ?? current ?? 'Docs'}
              </span>
            }
            sub={
              current && (
                <span className="flex items-center gap-2">
                  {entry && <Tag tone={entry.group === 'Architecture' ? 'plan' : 'neutral'}>{entry.group}</Tag>}
                  <span className="font-mono text-xs text-ink-3">{current}</span>
                  {entry && <span className="text-xs text-ink-3">· edited {fmtAgo(entry.mtime)}</span>}
                </span>
              )
            }
            actions={
              current && (
                <Button onClick={() => open.mutate({ path: current })} disabled={open.isPending}>
                  <ExternalLink size={13} /> Open in editor
                </Button>
              )
            }
          />
          <article
            className="flex max-w-[860px] flex-col gap-3 px-6 py-5 [&_:is(h1,h2,h3,h4,h5,h6)]:scroll-mt-[calc(var(--sticky-h,0px)+24px)]"
            data-testid="doc-body"
          >
            {doc.error ? (
              <div className="text-sm text-dev">{doc.error.message}</div>
            ) : doc.data ? (
              <MarkdownView
                body={doc.data.text}
                resolve={resolve}
                onOpen={onOpen}
                headingIds
                onAnchor={(s) => current && go(current, s)}
                fence={(lang, text) => (lang === 'mermaid' ? <Mermaid code={text} /> : null)}
                inlineCode={(text) =>
                  SOURCE.test(text) ? (
                    <button
                      type="button"
                      onClick={() => onOpenFile(text)}
                      title="Open read-only"
                      className="rounded-sm bg-[var(--code-inline-bg)] px-1 py-px font-mono text-[0.92em] text-plan hover:underline"
                    >
                      {text}
                    </button>
                  ) : null
                }
              />
            ) : (
              <div className="text-sm text-ink-3">{current ? 'Loading…' : 'No docs found under docs/.'}</div>
            )}
          </article>
        </Panel>
      </div>
    </div>
  );
}

function IndexItem({ doc, on, onPick }: { doc: DocEntry; on: boolean; onPick: (path: string, slug?: string) => void }) {
  const toc = on ? doc.headings.filter((h) => h.depth === 2) : [];
  return (
    <div>
      <button
        type="button"
        onClick={() => onPick(doc.path)}
        aria-current={on ? 'page' : undefined}
        title={doc.path}
        className={cx('flex w-full flex-col rounded-md px-2 py-1.5 text-left', on ? 'bg-sunken' : 'hover:bg-sunken')}
      >
        <span className={cx('truncate text-sm', on ? 'font-semibold text-ink' : 'text-ink-2')}>{doc.title}</span>
        <span className="truncate font-mono text-2xs text-ink-3">{doc.path.replace(/^docs\//, '')}</span>
      </button>
      {toc.length > 0 && (
        <div className="mt-0.5 mb-1 ml-2 flex flex-col border-l border-border pl-2">
          {toc.map((h) => (
            <button
              key={h.slug}
              type="button"
              onClick={() => onPick(doc.path, h.slug)}
              className="truncate rounded px-1.5 py-0.5 text-left text-xs text-ink-2 hover:bg-sunken hover:text-ink"
            >
              {h.text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SearchResults({
  loading,
  hits,
  onPick,
}: {
  loading: boolean;
  hits: { path: string; title: string; heading: string; slug: string; snippet: string }[];
  onPick: (h: { path: string; slug: string }) => void;
}) {
  if (loading) return <div className="p-2 text-sm text-ink-3">Searching…</div>;
  if (!hits.length) return <div className="p-2 text-sm text-ink-3">No matches.</div>;
  return (
    <div className="flex flex-col gap-0.5" data-testid="docs-search-results">
      {hits.map((h) => (
        <button
          key={`${h.path}#${h.slug}`}
          type="button"
          onClick={() => onPick(h)}
          className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-sunken"
        >
          <span className="truncate text-sm text-ink">{h.heading}</span>
          <span className="truncate text-2xs text-ink-3">{h.title}</span>
          {h.snippet && <span className="line-clamp-2 text-xs text-ink-2">{h.snippet}</span>}
        </button>
      ))}
    </div>
  );
}

/** "Read about this" in the architecture node panel: the doc sections that mention the node. */
export function ReadAboutThis({ nodeId, onRead }: { nodeId: string; onRead: (t: DocTarget) => void }) {
  const trpc = useTRPC();
  const { data: links = [] } = useQuery(trpc.dev.docLinks.queryOptions({ nodeId }));
  if (!links.length) return null;
  return (
    <section data-testid="read-about">
      <div className="mb-1.5 text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">Read about this</div>
      <div className="flex flex-col">
        {links.map((l) => (
          <button
            key={`${l.path}#${l.slug}`}
            type="button"
            onClick={() => onRead({ path: l.path, slug: l.slug, nonce: Date.now() })}
            className="flex items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs text-ink-2 hover:bg-sunken hover:text-ink"
          >
            <BookOpen size={12} className="shrink-0 text-ink-3" />
            <span className="truncate">
              <span className="text-ink">{l.heading}</span> <span className="text-ink-3">· {l.title}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
