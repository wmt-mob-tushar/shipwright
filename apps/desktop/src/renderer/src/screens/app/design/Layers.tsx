import { ChevronRight, ImageOff, Search, Smartphone, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { KNOWN_STATES, type Screen, stateLabel, stateTone } from './model';

/** Left rail: search, state filters with counts, and the screens grouped by module like Figma's layer list. */
export function Layers({
  screens,
  shown,
  query,
  onQuery,
  states,
  onStates,
  collapsed,
  onCollapsed,
  selected,
  onSelect,
  warnings,
}: {
  /** Every screen (counts). */
  screens: Screen[];
  /** Screens after the state filter (what the canvas shows). */
  shown: Screen[];
  query: string;
  onQuery: (q: string) => void;
  states: string[];
  onStates: (s: string[]) => void;
  collapsed: Record<string, boolean>;
  onCollapsed: (c: Record<string, boolean>) => void;
  selected: string | null;
  onSelect: (id: string) => void;
  warnings: string[];
}) {
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const s of screens) c[s.state.toLowerCase()] = (c[s.state.toLowerCase()] ?? 0) + 1;
    return c;
  }, [screens]);
  const extra = Object.keys(counts).filter((s) => !(KNOWN_STATES as readonly string[]).includes(s));
  const q = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const m = new Map<string, Screen[]>();
    for (const s of shown) {
      if (
        q &&
        !`${s.name} ${s.module} ${s.state} ${s.file} ${s.id}`.toLowerCase().includes(q) // search name, module, file
      )
        continue;
      const list = m.get(s.module);
      if (list) list.push(s);
      else m.set(s.module, [s]);
    }
    return [...m];
  }, [shown, q]);
  const listed = groups.reduce((n, [, l]) => n + l.length, 0);

  const toggle = (s: string) => onStates(states.includes(s) ? states.filter((x) => x !== s) : [...states, s]);

  // Keep the selected row in view when the selection comes from the canvas or the keyboard.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    listRef.current
      ?.querySelector(`[data-layer="${CSS.escape(selected)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selected]);

  return (
    <aside className="flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:w-[232px] 2xl:w-[256px]">
      <header className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
        <h3 className="m-0 text-base font-semibold text-ink">Layers</h3>
        <span className="font-mono text-xs text-ink-3">
          {listed === screens.length ? screens.length : `${listed}/${screens.length}`}
        </span>
      </header>
      <div className="px-3">
        <label className="flex h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2.5 focus-within:border-plan">
          <Search size={12} className="shrink-0 text-ink-3" />
          <input
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onQuery('');
                (e.target as HTMLInputElement).blur();
              }
              if (e.key === 'Enter') {
                const first = groups[0]?.[1][0];
                if (first) onSelect(first.id);
              }
            }}
            placeholder="Search screens"
            aria-label="Search screens"
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-3"
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => onQuery('')} className="text-ink-3">
              <X size={12} />
            </button>
          )}
        </label>
      </div>
      <fieldset className="m-0 flex flex-wrap gap-1 border-0 px-3 pb-2.5 pt-2" aria-label="Filter by state">
        <FilterChip label="All" count={screens.length} on={!states.length} onClick={() => onStates([])} />
        {[...KNOWN_STATES, ...extra].map((s) => (
          <FilterChip
            key={s}
            label={stateLabel(s)}
            count={counts[s] ?? 0}
            on={states.includes(s)}
            onClick={() => toggle(s)}
          />
        ))}
      </fieldset>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto border-t border-border py-1.5">
        {groups.length === 0 && (
          <div className="px-3.5 py-6 text-center text-xs text-ink-3">
            {q ? `No screen matches “${query.trim()}”.` : 'No screens in these states.'}
          </div>
        )}
        {groups.map(([module, list]) => {
          const open = q ? true : !collapsed[module];
          return (
            <div key={module} className="flex flex-col">
              <button
                type="button"
                onClick={() => onCollapsed({ ...collapsed, [module]: open })}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-bg"
                aria-expanded={open}
              >
                <ChevronRight
                  size={12}
                  className={cx('shrink-0 text-ink-3 transition-transform', open && 'rotate-90')}
                />
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{module}</span>
                <span className="font-mono text-2xs text-ink-3">{list.length}</span>
              </button>
              {open &&
                list.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    data-layer={s.id}
                    onClick={() => onSelect(s.id)}
                    className={cx(
                      'group flex items-center gap-2 py-[5px] pl-7 pr-2.5 text-left',
                      s.id === selected ? 'bg-plan-soft' : 'hover:bg-bg',
                    )}
                    title={s.file}
                  >
                    {s.exists ? (
                      <Smartphone
                        size={12}
                        className={cx('shrink-0', s.id === selected ? 'text-plan' : 'text-ink-3')}
                      />
                    ) : (
                      <ImageOff size={12} className="shrink-0 text-dev" />
                    )}
                    <span
                      className={cx(
                        'min-w-0 flex-1 truncate text-sm',
                        s.id === selected ? 'font-medium text-plan' : 'text-ink',
                      )}
                    >
                      {s.name}
                    </span>
                    <Tag tone={stateTone(s.state)} className="px-1! py-0! text-2xs!">
                      {stateLabel(s.state)}
                    </Tag>
                  </button>
                ))}
            </div>
          );
        })}
      </div>
      {warnings.length > 0 && (
        <div className="flex gap-2 border-t border-border bg-research-soft px-3 py-2 text-2xs leading-4 text-research">
          <TriangleAlert size={12} className="mt-0.5 shrink-0" />
          <div className="flex min-w-0 flex-col gap-0.5" title={warnings.join('\n')}>
            {warnings.slice(0, 3).map((w) => (
              <span key={w} className="line-clamp-2">
                {w}
              </span>
            ))}
            {warnings.length > 3 && <span>+{warnings.length - 3} more</span>}
          </div>
        </div>
      )}
    </aside>
  );
}

function FilterChip({ label, count, on, onClick }: { label: string; count: number; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      disabled={!count && !on}
      className={cx(
        'inline-flex items-center gap-1 rounded-[10px] border px-[7px] py-px text-2xs font-medium transition-colors disabled:opacity-40',
        on ? 'border-ink bg-ink text-on-ink' : 'border-border bg-surface text-ink-2 hover:border-border-strong',
      )}
    >
      {label}
      <span className={cx('font-mono', on ? 'text-on-ink/70' : 'text-ink-3')}>{count}</span>
    </button>
  );
}
