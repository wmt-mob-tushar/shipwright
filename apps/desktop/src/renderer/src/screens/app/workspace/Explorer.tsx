import { useQuery } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Link2,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import {
  ancestors,
  baseName,
  CHANGE_LABEL,
  CHANGE_TONE,
  dirName,
  type Lane,
  laneChip,
  type WsChange,
  type WsEntry,
  type WsRoot,
} from './model';

const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;
const CODE =
  /\.(dart|kt|kts|swift|m|mm|java|ts|tsx|js|jsx|mjs|cjs|gradle|py|rb|go|rs|sh|sql|yaml|yml|json|xml|html|css)$/i;
const fileIcon = (name: string) => (IMAGE.test(name) ? FileImage : CODE.test(name) ? FileCode2 : FileText);

/** Left rail: the worktree switcher, a name filter, "Changed only", and the lazy file tree of the selected root. */
export function Explorer({
  appId,
  roots,
  lanes,
  root,
  onRoot,
  selected,
  reveal,
  onOpen,
}: {
  appId: string;
  roots: WsRoot[];
  lanes: Lane[];
  root: string;
  onRoot: (id: string) => void;
  /** The path open in the viewer, when it is in this root. */
  selected: string | null;
  /** Opens the folders down to this path (deep links, opening from a commit). */
  reveal: { path: string; n: number } | null;
  onOpen: (path: string) => void;
}) {
  const trpc = useTRPC();
  const current = roots.find((r) => r.id === root) ?? roots[0];
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [changedOnly, setChangedOnly] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, string[]>>({});
  const open = useMemo(() => new Set(expanded[root] ?? []), [expanded, root]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 180);
    return () => clearTimeout(t);
  }, [query]);

  // Reveal: open every folder on the way to the file.
  useEffect(() => {
    if (!reveal) return;
    setExpanded((e) => {
      const have = new Set(e[root] ?? []);
      const add = ancestors(reveal.path).filter((a) => !have.has(a));
      return add.length ? { ...e, [root]: [...have, ...add] } : e;
    });
  }, [reveal, root]);

  const status = useQuery({ ...trpc.workspace.status.queryOptions({ appId, root }), refetchInterval: 20_000 });
  const changes = status.data ?? [];
  const byPath = useMemo(() => new Map(changes.map((c) => [c.path, c])), [changes]);
  /** Changed files under each folder, for the folder dot. */
  const dirCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of changes) for (const a of ancestors(c.path)) m.set(a, (m.get(a) ?? 0) + 1);
    return m;
  }, [changes]);

  const search = useQuery({
    ...trpc.workspace.search.queryOptions({ appId, root, q: debounced }),
    enabled: debounced.length > 0,
    placeholderData: (prev) => prev,
  });

  const toggle = (path: string) =>
    setExpanded((e) => {
      const have = new Set(e[root] ?? []);
      if (have.has(path)) have.delete(path);
      else have.add(path);
      return { ...e, [root]: [...have] };
    });

  const q = debounced.toLowerCase();
  const changedList = changedOnly
    ? changes.filter((c) => !q || c.path.toLowerCase().includes(q)).sort((a, b) => a.path.localeCompare(b.path))
    : [];

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    const id = setTimeout(
      () =>
        listRef.current?.querySelector(`[data-path="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: 'nearest' }),
      120,
    );
    return () => clearTimeout(id);
  }, [selected]);

  return (
    <aside
      className="flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:w-[244px] 2xl:w-[288px]"
      data-testid="ws-explorer"
    >
      <header className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
        <h3 className="m-0 text-base font-semibold text-ink">Explorer</h3>
        {changes.length > 0 && (
          <span className="font-mono text-xs text-research" title="Uncommitted files in this root">
            {changes.length} changed
          </span>
        )}
      </header>
      <div className="flex flex-col gap-2 px-3 pb-2.5">
        {current && <RootSwitcher roots={roots} lanes={lanes} current={current} onPick={onRoot} />}
        <label className="flex h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2.5 focus-within:border-plan">
          <Search size={12} className="shrink-0 text-ink-3" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQuery('');
                (e.target as HTMLInputElement).blur();
              }
              if (e.key === 'Enter') {
                const first = changedOnly ? changedList[0]?.path : search.data?.[0];
                if (first) onOpen(first);
              }
            }}
            placeholder="Filter files by name"
            aria-label="Filter files by name"
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-3"
          />
          {query && (
            <button type="button" aria-label="Clear filter" onClick={() => setQuery('')} className="text-ink-3">
              <X size={12} />
            </button>
          )}
        </label>
        <button
          type="button"
          role="switch"
          aria-checked={changedOnly}
          onClick={() => setChangedOnly((v) => !v)}
          className="flex items-center gap-2 self-start rounded-md text-xs font-medium text-ink-2 hover:text-ink"
        >
          <span
            className={cx(
              'relative inline-flex h-[16px] w-[28px] shrink-0 rounded-full transition-colors',
              changedOnly ? 'bg-ink' : 'bg-border-strong',
            )}
          >
            <span
              className={cx(
                'absolute top-[2px] size-3 rounded-full bg-surface shadow-sm transition-[left]',
                changedOnly ? 'left-[14px]' : 'left-[2px]',
              )}
            />
          </span>
          Changed only
          <span className="font-mono text-2xs text-ink-3">{changes.length}</span>
        </button>
      </div>
      <div
        ref={listRef}
        className="min-h-0 flex-1 overflow-y-auto border-t border-border px-1.5 py-1.5"
        data-testid="ws-tree"
        role="tree"
        aria-label={`Files in ${current?.module ?? 'the app folder'}`}
      >
        {changedOnly ? (
          changedList.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs leading-4 text-ink-3">
              {q ? `No changed file matches “${debounced}”.` : 'Nothing uncommitted in this root.'}
            </div>
          ) : (
            changedList.map((c) => (
              <FlatRow key={c.path} path={c.path} change={c} active={c.path === selected} onOpen={onOpen} />
            ))
          )
        ) : debounced ? (
          search.isLoading ? (
            <div className="px-3 py-4 text-xs text-ink-3">Searching…</div>
          ) : (search.data ?? []).length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-ink-3">No file name matches “{debounced}”.</div>
          ) : (
            (search.data ?? []).map((p) => (
              <FlatRow key={p} path={p} change={byPath.get(p)} active={p === selected} onOpen={onOpen} />
            ))
          )
        ) : (
          <Dir
            appId={appId}
            root={root}
            dir=""
            depth={0}
            open={open}
            onToggle={toggle}
            selected={selected}
            onOpen={onOpen}
            byPath={byPath}
            changes={changes}
            dirCounts={dirCounts}
          />
        )}
      </div>
    </aside>
  );
}

function RootSwitcher({
  roots,
  lanes,
  current,
  onPick,
}: {
  roots: WsRoot[];
  lanes: Lane[];
  current: WsRoot;
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  const laneOf = (r: WsRoot) => (r.module ? lanes.find((l) => l.module === r.module) : undefined);
  const chip = laneChip(laneOf(current));
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Switch worktree"
        data-testid="ws-root-switcher"
        className="flex w-full items-center gap-2 rounded-lg border border-border-strong bg-bg px-2.5 py-1.5 text-left hover:bg-sunken"
      >
        <GitBranch size={13} className={cx('shrink-0', current.module ? 'text-plan' : 'text-ink-2')} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-ink">{current.module ?? 'App folder'}</span>
          <span className="truncate font-mono text-2xs text-ink-3">
            {current.branch ?? 'not a git repo'}
            {current.module ? ' · worktree' : ''}
          </span>
        </span>
        {chip && (
          <Tag tone={chip.tone} className="px-1! py-0! text-2xs!">
            {chip.label}
          </Tag>
        )}
        <ChevronDown size={13} className="shrink-0 text-ink-3" />
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Worktrees"
          className="absolute inset-x-0 top-[calc(100%+4px)] z-30 flex max-h-[360px] flex-col overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-pop"
        >
          {roots.map((r) => {
            const c = laneChip(laneOf(r));
            const on = r.id === current.id;
            return (
              <button
                key={r.id}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => {
                  onPick(r.id);
                  setOpen(false);
                }}
                className={cx('flex items-start gap-2 px-2.5 py-1.5 text-left', on ? 'bg-plan-soft' : 'hover:bg-bg')}
              >
                <span className="mt-0.5 w-3.5 shrink-0">{on && <Check size={13} className="text-plan" />}</span>
                <span className="flex min-w-0 flex-1 flex-col gap-px">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-ink">{r.module ?? 'App folder'}</span>
                    {c && (
                      <Tag tone={c.tone} className="px-1! py-0! text-2xs!">
                        {c.label}
                      </Tag>
                    )}
                  </span>
                  <span className="truncate font-mono text-2xs text-ink-3">{r.branch ?? 'not a git repo'}</span>
                  {(r.ahead > 0 || r.changed > 0) && (
                    <span className="text-2xs text-ink-3">
                      {[
                        r.ahead > 0 && `${r.ahead} commit${r.ahead === 1 ? '' : 's'} ahead`,
                        r.changed > 0 && `${r.changed} uncommitted`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
          {roots.length === 1 && (
            <div className="border-t border-border px-3 py-2 text-2xs leading-4 text-ink-3">
              Module worktrees appear here when the Build phase starts a module.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Badge({ change }: { change: WsChange | undefined }) {
  if (!change) return null;
  return (
    <span
      className={cx('w-3 shrink-0 text-center font-mono text-2xs font-semibold', CHANGE_TONE[change.status])}
      title={CHANGE_LABEL[change.status]}
    >
      {change.status}
    </span>
  );
}

function FlatRow({
  path,
  change,
  active,
  onOpen,
}: {
  path: string;
  change: WsChange | undefined;
  active: boolean;
  onOpen: (p: string) => void;
}) {
  const Icon = fileIcon(path);
  const dir = dirName(path);
  return (
    <button
      type="button"
      data-path={path}
      onClick={() => onOpen(path)}
      title={path}
      className={cx(
        'flex w-full items-center gap-2 rounded-md px-2 py-[5px] text-left',
        active ? 'bg-plan-soft' : 'hover:bg-bg',
      )}
    >
      <Icon size={13} className={cx('shrink-0', active ? 'text-plan' : 'text-ink-3')} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cx(
            'truncate font-mono text-xs',
            active ? 'font-semibold text-plan' : 'text-ink',
            change?.status === 'D' && 'line-through decoration-dev/60',
          )}
        >
          {baseName(path)}
        </span>
        {dir && <span className="truncate font-mono text-2xs text-ink-3">{dir}</span>}
      </span>
      <Badge change={change} />
    </button>
  );
}

function Dir({
  appId,
  root,
  dir,
  depth,
  open,
  onToggle,
  selected,
  onOpen,
  byPath,
  changes,
  dirCounts,
}: {
  appId: string;
  root: string;
  dir: string;
  depth: number;
  open: Set<string>;
  onToggle: (p: string) => void;
  selected: string | null;
  onOpen: (p: string) => void;
  byPath: Map<string, WsChange>;
  changes: WsChange[];
  dirCounts: Map<string, number>;
}) {
  const trpc = useTRPC();
  const list = useQuery({
    ...trpc.workspace.list.queryOptions({ appId, root, dir }),
    placeholderData: (prev) => prev,
    retry: false,
  });
  // Deleted files are gone from disk; show them from git status so the change is visible.
  const entries = useMemo(() => {
    const have = list.data ?? [];
    const names = new Set(have.map((e) => e.name));
    const gone: WsEntry[] = changes
      .filter((c) => c.status === 'D' && dirName(c.path) === dir && !names.has(baseName(c.path)))
      .map((c) => ({ name: baseName(c.path), path: c.path, dir: false, size: 0, link: false, outside: false }));
    if (!gone.length) return have;
    const shipwright = have.filter((e) => e.path === '.shipwright');
    const rest = have.filter((e) => e.path !== '.shipwright');
    return [...rest, ...gone, ...shipwright].sort(
      (a, b) =>
        Number(a.path === '.shipwright') - Number(b.path === '.shipwright') ||
        Number(b.dir) - Number(a.dir) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
    );
  }, [list.data, changes, dir]);
  const pad = 6 + depth * 14;

  if (list.isLoading)
    return (
      <div className="py-1 text-2xs text-ink-3" style={{ paddingLeft: pad + 18 }}>
        Loading…
      </div>
    );
  if (list.isError)
    return (
      <div className="py-1 text-2xs text-dev" style={{ paddingLeft: pad + 18 }}>
        {list.error.message}
      </div>
    );
  if (!entries.length)
    return (
      <div className="py-1 text-2xs text-ink-3" style={{ paddingLeft: pad + 18 }}>
        {depth === 0 ? 'This folder is empty.' : 'Empty'}
      </div>
    );

  return (
    <>
      {entries.map((e) => {
        if (e.dir) {
          const isOpen = open.has(e.path) && !e.outside;
          const n = dirCounts.get(e.path) ?? 0;
          const shipwright = e.path === '.shipwright';
          return (
            <div key={e.path} role="none" className={cx(shipwright && 'mt-1.5 border-t border-border pt-1.5')}>
              <button
                type="button"
                role="treeitem"
                aria-expanded={isOpen}
                data-path={e.path}
                onClick={() => !e.outside && onToggle(e.path)}
                style={{ paddingLeft: pad }}
                title={e.outside ? 'A link to a folder outside the workspace' : e.path}
                className="flex w-full items-center gap-1.5 rounded-md py-[5px] pr-2 text-left hover:bg-bg"
              >
                <ChevronRight
                  size={12}
                  className={cx('shrink-0 text-ink-3 transition-transform', isOpen && 'rotate-90')}
                />
                {isOpen ? (
                  <FolderOpen size={13} className="shrink-0 text-ink-2" />
                ) : (
                  <Folder size={13} className="shrink-0 text-ink-2" />
                )}
                <span
                  className={cx(
                    'min-w-0 flex-1 truncate font-mono text-xs',
                    shipwright || e.outside ? 'text-ink-3' : 'text-ink',
                  )}
                >
                  {e.name}
                </span>
                {shipwright && <span className="shrink-0 text-2xs text-ink-3">logs · context</span>}
                {e.link && <Link2 size={11} className="shrink-0 text-ink-3" />}
                {n > 0 && (
                  <span
                    className="flex shrink-0 items-center gap-1 font-mono text-2xs text-research"
                    title={`${n} changed`}
                  >
                    <span className="size-1.5 rounded-full bg-research" />
                    {n}
                  </span>
                )}
              </button>
              {isOpen && (
                // biome-ignore lint/a11y/useSemanticElements: a tree's nested items are a group, not a form fieldset
                <div role="group">
                  <Dir
                    appId={appId}
                    root={root}
                    dir={e.path}
                    depth={depth + 1}
                    open={open}
                    onToggle={onToggle}
                    selected={selected}
                    onOpen={onOpen}
                    byPath={byPath}
                    changes={changes}
                    dirCounts={dirCounts}
                  />
                </div>
              )}
            </div>
          );
        }
        const active = e.path === selected;
        const change = byPath.get(e.path);
        const Icon = fileIcon(e.name);
        return (
          <button
            key={e.path}
            type="button"
            role="treeitem"
            aria-selected={active}
            data-path={e.path}
            onClick={() => onOpen(e.path)}
            style={{ paddingLeft: pad + 18 }}
            title={e.outside ? 'A link to a file outside the workspace' : e.path}
            className={cx(
              'flex w-full items-center gap-1.5 rounded-md py-[5px] pr-2 text-left',
              active ? 'bg-plan-soft' : 'hover:bg-bg',
            )}
          >
            <Icon size={13} className={cx('shrink-0', active ? 'text-plan' : 'text-ink-3')} />
            <span
              className={cx(
                'min-w-0 flex-1 truncate font-mono text-xs',
                active ? 'font-semibold text-plan' : e.outside ? 'text-ink-3' : 'text-ink',
                change?.status === 'D' && 'line-through decoration-dev/60',
              )}
            >
              {e.name}
            </span>
            {e.link && <Link2 size={11} className="shrink-0 text-ink-3" />}
            <Badge change={change} />
          </button>
        );
      })}
    </>
  );
}
