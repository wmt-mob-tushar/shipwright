import type { inferRouterOutputs } from '@trpc/server';
import { FileText, Folder, FolderOpen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cx } from '../../../lib/format';
import type { AppRouter } from '../../../lib/trpc';

export type TreeFile = inferRouterOutputs<AppRouter>['docs']['tree']['files'][number];

const GREEN =
  /^(done|approved|signed|passed?|ok|ready|fixed|closed|complete(d)?|shipped|released|go|testable|0 open)$/i;
const AMBER = /^(blocked|waiting|review|in[- ]review|needs[- ]review|draft|narrow|paused|pending|stale)$/i;
const RED = /^(failed|failing|fail|rejected|open|bug|build|building|broken|no-go|loop.*)$/i;
const BLUE = /^(doing|in[- ]progress|running|wip|active)$/i;

/** Front matter status → the design's meta colours (green done, amber blocked, red build/failed, grey todo). */
export const statusTone = (s: string) =>
  GREEN.test(s)
    ? 'text-qa'
    : AMBER.test(s)
      ? 'text-research'
      : RED.test(s)
        ? 'text-dev'
        : BLUE.test(s)
          ? 'text-plan'
          : 'text-ink-3';

const ancestors = (path: string) => {
  const parts = path.split('/');
  return parts.slice(1, -1).map((_, i) => parts.slice(0, i + 2).join('/'));
};

/** Left column: every file under docs/, folders with file counts, "you" for uncommitted edits, else the status. */
export function FileTree({
  label,
  files,
  selected,
  onPick,
}: {
  label: string;
  files: TreeFile[];
  selected: string | null;
  onPick: (path: string) => void;
}) {
  // Small trees start fully open; big ones open only the folders on the way to the selected file.
  const [closed, setClosed] = useState<Set<string>>(() => {
    if (files.length <= 80) return new Set();
    const keep = new Set(selected ? ancestors(selected) : []);
    return new Set(files.filter((f) => f.dir && !keep.has(f.path)).map((f) => f.path));
  });
  useEffect(() => {
    if (!selected) return;
    setClosed((c) => {
      const open = ancestors(selected).filter((a) => c.has(a));
      if (!open.length) return c;
      const n = new Set(c);
      for (const a of open) n.delete(a);
      return n;
    });
  }, [selected]);

  const toggle = (path: string) =>
    setClosed((c) => {
      const n = new Set(c);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });

  const hidden = (f: TreeFile) => [...closed].some((d) => f.path.startsWith(`${d}/`));
  const leafs = files.filter((f) => !f.dir);

  return (
    <nav
      aria-label="Documents"
      className="flex w-full shrink-0 flex-col gap-px rounded-xl border border-border bg-surface px-2 py-3 lg:sticky lg:top-[calc(var(--sticky-h,0px)_+_16px)] lg:max-h-[calc(100vh_-_56px_-_var(--sticky-h,0px)_-_40px)] lg:w-[240px] lg:overflow-y-auto"
    >
      <div className="truncate px-1 font-mono text-xs text-ink-3" title={label}>
        {label}
      </div>
      <div className="h-1.5 w-px shrink-0" />
      {files.map((f) => {
        if (hidden(f)) return null;
        const name = `${f.path.split('/').pop() ?? f.path}${f.dir ? '/' : ''}`;
        const pad = { paddingLeft: 8 + f.depth * 16 };
        if (f.dir) {
          const inside = leafs.filter((x) => x.path.startsWith(`${f.path}/`));
          const isOpen = !closed.has(f.path);
          const tone =
            inside.length === 0
              ? 'text-ink-3'
              : /bug/i.test(name)
                ? 'text-dev'
                : inside.some((x) => x.status)
                  ? 'text-qa'
                  : 'text-ink-3';
          return (
            <button
              key={f.path}
              type="button"
              onClick={() => toggle(f.path)}
              aria-expanded={isOpen}
              style={pad}
              className="flex w-full items-center gap-2 rounded-md py-1.5 pr-2 text-left hover:bg-sunken/60"
            >
              {isOpen ? (
                <FolderOpen size={14} className="shrink-0 text-ink-2" />
              ) : (
                <Folder size={14} className="shrink-0 text-ink-2" />
              )}
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{name}</span>
              {inside.length > 0 && (
                <span className={cx('shrink-0 text-2xs font-medium tabular-nums', tone)}>{inside.length}</span>
              )}
            </button>
          );
        }
        const active = f.path === selected;
        return (
          <button
            key={f.path}
            type="button"
            onClick={() => onPick(f.path)}
            aria-current={active ? 'page' : undefined}
            style={pad}
            title={f.owner ? `${f.path} · owner ${f.owner}` : f.path}
            className={cx(
              'flex w-full items-center gap-2 rounded-md py-1.5 pr-2 text-left',
              active ? 'bg-sunken' : 'hover:bg-sunken/60',
            )}
          >
            <FileText size={14} className="shrink-0 text-ink-2" />
            <span className={cx('min-w-0 flex-1 truncate font-mono text-xs text-ink', active && 'font-semibold')}>
              {name}
            </span>
            {f.edited ? (
              <span className="shrink-0 text-2xs font-medium text-plan">you</span>
            ) : (
              f.status && (
                <span className={cx('max-w-[72px] shrink-0 truncate text-2xs font-medium', statusTone(f.status))}>
                  {f.status}
                </span>
              )
            )}
          </button>
        );
      })}
    </nav>
  );
}
