import { summarizeAgentText } from '@shipwright/shared';
import type { ReactNode } from 'react';
import { useMemo, useState } from 'react';
import { cx } from '../lib/format';

/**
 * An agent's reply as a short line (its question or first meaningful sentence, ≤160 chars, no markdown) with a
 * "Show more" toggle for the whole text. Used by the bell, Home's Needs you / activity and the Pipeline rail.
 * `prefix` (e.g. the app name) is shown before the summary. The toggle stops click propagation so the row it sits
 * in can still be a link.
 */
export function AgentText({
  text,
  prefix,
  max,
  className,
}: {
  text: string | null | undefined;
  prefix?: ReactNode;
  max?: number;
  className?: string;
}) {
  const s = useMemo(() => summarizeAgentText(text, max), [text, max]);
  const [open, setOpen] = useState(false);
  return (
    <span className={cx('block min-w-0', className)}>
      <span className={cx('block break-words', open && 'whitespace-pre-line')}>
        {prefix && (
          <>
            {prefix}
            {s.summary && ' · '}
          </>
        )}
        {open ? s.full : s.summary}
      </span>
      {s.truncated && (
        // biome-ignore lint/a11y/useSemanticElements: rows that hold this are often <button>s themselves, and a button can't nest in a button
        <span
          role="button"
          tabIndex={0}
          aria-expanded={open}
          className="mt-0.5 inline-block cursor-pointer text-xs font-medium text-ink-3 hover:text-ink hover:underline"
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
            setOpen((v) => !v);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.stopPropagation();
            e.preventDefault();
            setOpen((v) => !v);
          }}
        >
          {open ? 'Show less' : 'Show more'}
        </span>
      )}
    </span>
  );
}

/** The short line alone, for toasts and OS-style one-liners. */
export const agentSummary = (text: string | null | undefined, max?: number) => summarizeAgentText(text, max).summary;
