import type { FlowHealth, ProviderCard } from '../../../../../main/providers';
import { BrandIcon, hasBrand } from '../../../components/BrandIcon';
import { cx } from '../../../lib/format';

/** Health as the flow, the dots and the 24-hour grid colour it. */
export const statusOf = (p: Pick<ProviderCard, 'status'>): FlowHealth =>
  p.status === 'not-connected' ? 'down' : p.status === 'off' ? 'standby' : p.status;

export const STATUS_DOT: Record<FlowHealth, { bg: string; text: string }> = {
  healthy: { bg: 'bg-qa', text: 'text-qa' },
  cooling: { bg: 'bg-research', text: 'text-research' },
  down: { bg: 'bg-dev', text: 'text-dev' },
  standby: { bg: 'bg-ink-3', text: 'text-ink-3' },
};
export const STATUS_LABEL: Record<FlowHealth, string> = {
  healthy: 'healthy',
  cooling: 'cooling',
  down: 'down',
  standby: 'standby',
};

/** Cells of the 24-hour grid (standby is a faint cell, as in the frames). */
export const CELL: Record<FlowHealth, string> = {
  healthy: 'bg-qa',
  cooling: 'bg-research',
  down: 'bg-dev',
  standby: 'bg-border',
};

const VENDOR: Record<ProviderCard['vendor'], string> = {
  anthropic: 'bg-claude',
  openai: 'bg-qa',
  google: 'bg-plan',
  local: 'bg-ink-3',
  other: 'bg-backend',
};

/** Requests in a window as a per-hour rate. */
export const rate = (n: number, windowMin: number): string => {
  const r = (n * 60) / windowMin;
  return r >= 10 || r === 0 ? String(Math.round(r)) : r.toFixed(1);
};

/** The mark for a provider card: its vendor's CLI, a CLI by its binary (`cli:<bin>`), or a free provider. */
function brandOfCard(p: { vendor: string; id?: string; kindLabel?: string }): string | null {
  const id = p.id ?? '';
  // An API key shows the vendor's mark; a plan login shows its CLI's (Claude Code, Codex).
  const apiKey = /api key/i.test(p.kindLabel ?? '') || /_key$/.test(id);
  const key =
    p.vendor === 'anthropic'
      ? apiKey
        ? 'anthropic'
        : 'claude'
      : p.vendor === 'openai'
        ? apiKey
          ? 'openai'
          : 'codex'
        : id.startsWith('cli:')
          ? id.slice(4)
          : id.startsWith('acc_free_')
            ? id.slice(9)
            : p.vendor === 'local'
              ? 'ollama'
              : id;
  return hasBrand(key) ? key : null;
}

/** Badge of a provider: its brand mark, or a letter coloured by vendor (white letter in both themes, as in the frames). */
export function ProviderBadge({
  p,
  size = 32,
}: {
  p: Pick<ProviderCard, 'glyph' | 'vendor' | 'enabled' | 'accountId'> & { id?: string; kindLabel?: string };
  size?: number;
}) {
  const brand = brandOfCard(p);
  if (brand)
    return (
      <span
        className={cx(
          'inline-flex shrink-0 items-center justify-center rounded-md border border-border bg-surface',
          !p.accountId && !p.enabled && p.vendor !== 'openai' && p.vendor !== 'anthropic' && 'opacity-70',
        )}
        style={{ width: size, height: size }}
        aria-hidden
      >
        <BrandIcon id={brand} size={Math.round(size * 0.6)} />
      </span>
    );
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-md font-semibold text-on-ink',
        VENDOR[p.vendor],
        !p.accountId && !p.enabled && p.vendor !== 'openai' && p.vendor !== 'anthropic' && 'opacity-70',
      )}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }}
      aria-hidden
    >
      {p.glyph}
    </span>
  );
}
