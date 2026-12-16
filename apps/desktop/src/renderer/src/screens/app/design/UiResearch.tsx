import { ChevronDown, ExternalLink, Search } from 'lucide-react';
import { useState } from 'react';
import { MadeWith } from '../../../components/MadeWith';
import { PanelHeader } from '../../../components/ui';
import { cx } from '../../../lib/format';

type Research = {
  direction: string | null;
  references: { source: string; name: string; link: string; lesson: string }[];
  moodboard: string | null;
};

const SOURCE_TONE: Record<string, string> = {
  mobbin: 'bg-plan-soft text-plan',
  dribbble: 'bg-mkt-soft text-mkt',
  behance: 'bg-backend-soft text-backend',
  'app store': 'bg-sunken text-ink-2',
  'google play': 'bg-qa-soft text-qa',
};

/**
 * Design › UI research (step design:research): the direction the designer chose after studying Mobbin, Dribbble,
 * Behance and the leading similar apps, the moodboard it drew in Pencil, and every reference with its lesson.
 */
export function UiResearch({
  research,
  by,
}: {
  research: Research | null | undefined;
  by: { model: string; cli: string; sessionId: string } | null | undefined;
}) {
  const [open, setOpen] = useState(true);
  const [big, setBig] = useState(false);
  if (!research) return null;
  return (
    <section className="w-full rounded-xl border border-border bg-surface" data-testid="ui-research">
      <PanelHeader
        title="UI research"
        count={`${research.references.length} references · Mobbin, Dribbble, similar apps`}
        divider={open}
        actions={
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="flex items-center gap-1 text-sm text-ink-2 hover:text-ink"
          >
            {open ? 'Hide' : 'Show'}
            <ChevronDown size={14} className={cx('transition-transform', open && 'rotate-180')} />
          </button>
        }
      />
      {open && (
        <div className="flex flex-col gap-4 p-4">
          {research.direction && (
            <div className="flex items-start gap-2 rounded-lg bg-plan-soft px-3 py-2 text-sm text-ink-2">
              <Search size={14} className="mt-0.5 shrink-0 text-plan" />
              <span>
                <span className="font-semibold text-plan">Direction: </span>
                {research.direction}
              </span>
            </div>
          )}
          <div className="flex flex-col gap-4 lg:flex-row">
            {research.moodboard && (
              <button
                type="button"
                onClick={() => setBig((v) => !v)}
                title={big ? 'Smaller' : 'Larger'}
                className={cx(
                  'shrink-0 overflow-hidden rounded-lg border border-border bg-bg',
                  big ? 'w-full' : 'w-full lg:w-[46%]',
                )}
              >
                <img src={research.moodboard} alt="UI moodboard drawn in Pencil" className="w-full object-contain" />
              </button>
            )}
            {!big && (
              <ul className="m-0 flex min-w-0 flex-1 list-none flex-col gap-2 p-0">
                {research.references.map((r) => (
                  <li key={r.link} className="flex items-start gap-2 rounded-lg border border-border px-3 py-2">
                    <span
                      className={cx(
                        'mt-0.5 shrink-0 rounded-md px-1.5 py-px text-2xs font-medium',
                        SOURCE_TONE[r.source.toLowerCase()] ?? 'bg-sunken text-ink-2',
                      )}
                    >
                      {r.source || 'Web'}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <a
                        href={r.link}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 truncate text-sm font-medium text-ink no-underline hover:text-plan"
                      >
                        {r.name || r.link} <ExternalLink size={12} className="shrink-0" />
                      </a>
                      {r.lesson && <span className="text-xs text-ink-3">{r.lesson}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <MadeWith by={by ?? null} />
        </div>
      )}
    </section>
  );
}
