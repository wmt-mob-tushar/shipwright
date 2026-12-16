import { isValidElement, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { slugger } from '../../../../../main/docslug';
import { CodeBlock } from '../../../components/CodeBlock';
import { cx } from '../../../lib/format';
import '../../../lib/code.css';

/** Same pattern the vault indexer uses: [[target]], [[target#heading]], [[target|alias]]. */
const WIKI = /\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g;

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

/** Remark plugin: turns [[wikilinks]] in text into links with a `#wiki:` url (code is left alone). */
function remarkWikilinks() {
  return (tree: MdNode) => {
    const walk = (node: MdNode) => {
      if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
      const out: MdNode[] = [];
      for (const child of node.children) {
        const v = child.value ?? '';
        if (child.type !== 'text' || !v.includes('[[')) {
          walk(child);
          out.push(child);
          continue;
        }
        let last = 0;
        for (const m of v.matchAll(WIKI)) {
          const i = m.index ?? 0;
          if (i > last) out.push({ type: 'text', value: v.slice(last, i) });
          const target = (m[1] ?? '').trim();
          out.push({
            type: 'link',
            url: `#wiki:${encodeURIComponent(target)}`,
            children: [{ type: 'text', value: (m[2] ?? '').trim() || target }],
          });
          last = i + m[0].length;
        }
        if (last < v.length) out.push({ type: 'text', value: v.slice(last) });
      }
      node.children = out;
    };
    walk(tree);
  };
}

const normalize = (p: string) => {
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
};
const baseKey = (p: string) => (p.split('/').pop() ?? p).replace(/\.(md|markdown)$/i, '').toLowerCase();

/**
 * Resolves a wikilink or relative link written in `fromPath` to a file in the docs tree (paths relative to the
 * app, e.g. "docs/03-prd.md"), the way the vault indexer does: relative path, then docs/-relative, then by name.
 */
export function resolveDoc(target: string, fromPath: string, files: string[]): string | null {
  let t = target.trim().replace(/[?#].*$/, '');
  try {
    t = decodeURIComponent(t);
  } catch {
    /* keep it as written */
  }
  t = t.replace(/^\.\//, '');
  if (!t || /^[a-z]+:/i.test(t)) return null;
  const set = new Set(files);
  const fromDir = fromPath.split('/').slice(0, -1).join('/');
  for (const cand of [normalize(`${fromDir}/${t}`), normalize(t), normalize(`docs/${t}`)])
    for (const c of [cand, `${cand}.md`]) if (set.has(c)) return c;
  const hits = files.filter((f) => baseKey(f) === baseKey(t));
  if (hits.length === 1) return hits[0] ?? null;
  if (hits.length) return hits.find((h) => h.endsWith(t) || h.endsWith(`${t}.md`)) ?? hits[0] ?? null;
  return null;
}

const LINK = 'cursor-pointer text-plan underline decoration-plan/30 underline-offset-2 hover:decoration-plan';

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};
const hastText = (n: HastNode): string =>
  n.type === 'text' ? (n.value ?? '') : (n.children ?? []).map(hastText).join('');

/** Rehype plugin: GitHub-style unique ids on h1–h6 (the same anchors main's docs index hands out). */
function rehypeHeadingIds() {
  return (tree: HastNode) => {
    const slug = slugger();
    const walk = (n: HastNode) => {
      if (n.type === 'element' && /^h[1-6]$/.test(n.tagName ?? ''))
        n.properties = { ...n.properties, id: slug(hastText(n).trim()) };
      else for (const c of n.children ?? []) walk(c);
    };
    walk(tree);
  };
}

/** The document body in the design's type: 16px headings, 13/20 text, dark code blocks, hairline tables. */
export function MarkdownView({
  body,
  resolve,
  onOpen,
  headingIds,
  fence,
  inlineCode,
  onAnchor,
}: {
  body: string;
  resolve: (target: string) => string | null;
  onOpen: (path: string) => void;
  /** Give headings anchor ids (Developer · Docs deep links). */
  headingIds?: boolean;
  /** Custom render for a fenced block (e.g. Mermaid); null falls back to the code block. */
  fence?: (lang: string | undefined, text: string) => ReactNode | null;
  /** Custom render for an inline code span; null keeps the default. */
  inlineCode?: (text: string) => ReactNode | null;
  /** In-page `#anchor` links; without it they render as plain text. */
  onAnchor?: (slug: string) => void;
}) {
  const internal = (path: string, children: ReactNode) => (
    <button type="button" onClick={() => onOpen(path)} className={cx(LINK, 'inline p-0 text-left')} title={path}>
      {children}
    </button>
  );
  const components: Components = {
    h1: ({ children, id }) => (
      <h1 id={id} className="m-0 mt-1 text-[20px] font-semibold tracking-[-0.3px] text-ink first:mt-0">
        {children}
      </h1>
    ),
    h2: ({ children, id }) => (
      <h2 id={id} className="m-0 mt-1.5 text-[16px] font-semibold tracking-[-0.2px] text-ink first:mt-0">
        {children}
      </h2>
    ),
    h3: ({ children, id }) => (
      <h3 id={id} className="m-0 mt-1 text-base font-semibold text-ink first:mt-0">
        {children}
      </h3>
    ),
    h4: ({ children, id }) => (
      <h4 id={id} className="m-0 text-md font-semibold text-ink">
        {children}
      </h4>
    ),
    h5: ({ children, id }) => (
      <h5 id={id} className="m-0 text-md font-semibold text-ink-2">
        {children}
      </h5>
    ),
    h6: ({ children, id }) => (
      <h6 id={id} className="m-0 text-sm font-semibold text-ink-2">
        {children}
      </h6>
    ),
    p: ({ children }) => <p className="m-0 text-md leading-5 text-ink">{children}</p>,
    ul: ({ children, className }) => (
      <ul
        className={cx(
          'm-0 flex flex-col gap-1 text-md leading-5 text-ink marker:text-ink-3 [&_ol]:mt-1 [&_ul]:mt-1',
          className?.includes('contains-task-list') ? 'list-none pl-0' : 'list-disc pl-5',
        )}
      >
        {children}
      </ul>
    ),
    ol: ({ children, start }) => (
      <ol
        start={start}
        className="m-0 flex list-decimal flex-col gap-1 pl-5 text-md leading-5 text-ink marker:text-ink-3 [&_ol]:mt-1 [&_ul]:mt-1"
      >
        {children}
      </ol>
    ),
    li: ({ children }) => <li className="pl-0.5 [&>p]:inline">{children}</li>,
    input: ({ checked, type }) =>
      type === 'checkbox' ? (
        <input type="checkbox" checked={!!checked} readOnly disabled className="mr-1.5 align-[-1px] accent-qa" />
      ) : null,
    blockquote: ({ children }) => (
      <blockquote className="m-0 flex flex-col gap-1.5 border-l-2 border-border-strong pl-3 text-ink-2 [&_p]:text-ink-2">
        {children}
      </blockquote>
    ),
    pre: ({ children }) => {
      // react-markdown hands the fence over as <code className="language-x">text</code>.
      const props = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : null;
      const text = String(props?.children ?? '').replace(/\n$/, '');
      const lang = /language-([\w+-]+)/.exec(props?.className ?? '')?.[1];
      return fence?.(lang, text) ?? <CodeBlock text={text} lang={lang} />;
    },
    code: ({ children, className }) =>
      (!className && typeof children === 'string' && inlineCode?.(children)) || (
        <code
          className={cx('rounded-sm bg-[var(--code-inline-bg)] px-1 py-px font-mono text-[0.92em] text-ink', className)}
        >
          {children}
        </code>
      ),
    table: ({ children }) => (
      <div className="w-full overflow-x-auto">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead className="bg-bg">{children}</thead>,
    th: ({ children, style }) => (
      <th style={style} className="border border-border px-2.5 py-1.5 text-left text-xs font-medium text-ink-3">
        {children}
      </th>
    ),
    td: ({ children, style }) => (
      <td style={style} className="border border-border px-2.5 py-1.5 align-top leading-[17px] text-ink">
        {children}
      </td>
    ),
    hr: () => <hr className="my-1 w-full border-0 border-t border-border" />,
    img: ({ alt }) => <span className="text-ink-3">[image{alt ? `: ${alt}` : ''}]</span>,
    a: ({ href = '', children }) => {
      if (href.startsWith('#wiki:')) {
        const target = decodeURIComponent(href.slice(6));
        const path = resolve(target);
        return path ? (
          internal(path, children)
        ) : (
          <span
            className="text-ink-2 underline decoration-dotted underline-offset-2"
            title={`${target} is not in docs/`}
          >
            {children}
          </span>
        );
      }
      if (/^(https?:|mailto:)/i.test(href))
        return (
          <a href={href} target="_blank" rel="noreferrer" className={LINK} title={href}>
            {children}
          </a>
        );
      if (href.startsWith('#') && href.length > 1 && onAnchor)
        return (
          <button
            type="button"
            onClick={() => onAnchor(decodeURIComponent(href.slice(1)))}
            className={cx(LINK, 'inline p-0 text-left')}
          >
            {children}
          </button>
        );
      const path = href.startsWith('#') ? null : resolve(href);
      return path ? internal(path, children) : <span className="text-plan">{children}</span>;
    },
  };
  return (
    <Markdown
      remarkPlugins={[remarkGfm, remarkWikilinks]}
      rehypePlugins={headingIds ? [rehypeHeadingIds] : []}
      components={components}
    >
      {body}
    </Markdown>
  );
}

type DiffRow =
  | { kind: 'hunk'; line: number; first: boolean }
  | { kind: 'gap' }
  | { kind: 'heading'; text: string; level: number }
  | { kind: 'line'; mark: ' ' | '+' | '-'; text: string; code: boolean };

/** Unified git diff → rows: hunk breaks, headings in context, and context / added / removed lines. */
export function parseDiff(diff: string): { rows: DiffRow[]; added: number; removed: number } {
  const rows: DiffRow[] = [];
  let inHunk = false;
  let fence = false;
  let hunks = 0;
  let added = 0;
  let removed = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('@@')) {
      const m = /\+(\d+)/.exec(raw);
      rows.push({ kind: 'hunk', line: Number(m?.[1] ?? 0), first: hunks === 0 });
      hunks += 1;
      inHunk = true;
      fence = false;
      continue;
    }
    if (!inHunk || raw === '' || raw.startsWith('\\')) continue;
    if (raw.startsWith('diff --git')) {
      inHunk = false;
      continue;
    }
    const mark = (raw[0] === '+' || raw[0] === '-' ? raw[0] : ' ') as ' ' | '+' | '-';
    const text = raw.slice(1);
    const isFence = /^\s*(```|~~~)/.test(text);
    const code = fence || isFence;
    if (isFence) fence = !fence;
    if (mark === '+') added += 1;
    if (mark === '-') removed += 1;
    if (mark === ' ' && !code) {
      if (!text.trim()) {
        if (rows.at(-1)?.kind !== 'gap') rows.push({ kind: 'gap' });
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(text);
      if (h) {
        rows.push({ kind: 'heading', text: h[2] ?? '', level: h[1]?.length ?? 2 });
        continue;
      }
    }
    rows.push({ kind: 'line', mark, text, code });
  }
  return { rows, added, removed };
}

const MARK = {
  ' ': { row: '', mark: 'text-ink-3', text: 'text-ink' },
  '+': { row: 'bg-[var(--code-add-bg)]', mark: 'text-[var(--code-add-mark)]', text: 'text-ink' },
  '-': { row: 'bg-[var(--code-del-bg)]', mark: 'text-[var(--code-del-mark)]', text: 'text-ink' },
} as const;

/** The design's diff: removed lines red-tinted with "−", added green with "+", context plain. */
export function DiffView({ rows }: { rows: DiffRow[] }) {
  return (
    <>
      {rows.map((r, i) => {
        const key = `${r.kind}-${i}`;
        if (r.kind === 'gap') return <div key={key} className="h-1.5 w-px shrink-0" />;
        if (r.kind === 'hunk')
          return r.first ? null : (
            <div key={key} className="flex w-full items-center gap-2 py-0.5 font-mono text-2xs text-ink-3">
              <span className="h-px flex-1 bg-border" />
              line {r.line}
              <span className="h-px flex-1 bg-border" />
            </div>
          );
        if (r.kind === 'heading')
          return (
            <div
              key={key}
              className={cx(
                'font-semibold text-ink',
                r.level <= 1
                  ? 'text-[18px] tracking-[-0.3px]'
                  : r.level === 2
                    ? 'text-[16px] tracking-[-0.2px]'
                    : 'text-base',
              )}
            >
              {r.text}
            </div>
          );
        const s = MARK[r.mark];
        return (
          <div key={key} className={cx('flex w-full gap-2.5 rounded-sm px-2 py-1', s.row)}>
            <span className={cx('w-2.5 shrink-0 font-mono text-sm leading-5', s.mark)}>
              {r.mark === '-' ? '−' : r.mark === '+' ? '+' : ''}
            </span>
            <span
              className={cx(
                'min-w-0 flex-1 whitespace-pre-wrap break-words',
                r.code ? 'font-mono text-sm leading-5' : 'text-md leading-5',
                s.text,
              )}
            >
              {r.text || ' '}
            </span>
          </div>
        );
      })}
    </>
  );
}
