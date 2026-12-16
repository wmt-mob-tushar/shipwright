import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Sparkles } from 'lucide-react';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';

const CLI: Record<string, string> = { claude: 'Claude Code', codex: 'Codex CLI', gemini: 'Gemini CLI' };

/**
 * "Created with Opus 5.5 · Claude Code" under work an agent drew (logos, screens, assets). Links to the session that
 * made it. `by` comes from the main process (the pipeline step's session).
 */
export function MadeWith({
  by,
  className,
  compact,
}: {
  by: { model: string; cli: string; sessionId: string }[] | { model: string; cli: string; sessionId: string } | null;
  className?: string;
  compact?: boolean;
}) {
  const trpc = useTRPC();
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const list = (Array.isArray(by) ? by : by ? [by] : []).filter((m) => m.model);
  if (!list.length) return null;
  const label = (id: string) => models.find((m) => m.id === id)?.label ?? id;
  return (
    <span
      className={cx('inline-flex flex-wrap items-center gap-1 text-xs text-ink-3', className)}
      data-testid="made-with"
    >
      <Sparkles size={12} className="shrink-0 text-plan" />
      Created with{' '}
      {list.map((m, i) => (
        <span key={m.model} className="inline-flex items-center gap-1">
          {i > 0 && <span>+</span>}
          <Link
            to="/agents/sessions"
            search={{ id: m.sessionId }}
            className="font-medium text-ink-2 no-underline hover:text-ink"
            title="Open the session that made it"
          >
            {label(m.model)}
          </Link>
          {!compact && <span>· {CLI[m.cli] ?? m.cli}</span>}
        </span>
      ))}
    </span>
  );
}
