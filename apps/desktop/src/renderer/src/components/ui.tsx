import { teamSoftToken } from '@shipwright/tokens';
import avatarBackend from '@shipwright/tokens/assets/rivet/avatar-backend.png';
import avatarDesign from '@shipwright/tokens/assets/rivet/avatar-design.png';
import avatarDevops from '@shipwright/tokens/assets/rivet/avatar-devops.png';
import avatarMarketing from '@shipwright/tokens/assets/rivet/avatar-marketing.png';
import avatarMobile from '@shipwright/tokens/assets/rivet/avatar-mobile.png';
import avatarProduct from '@shipwright/tokens/assets/rivet/avatar-product.png';
import avatarQa from '@shipwright/tokens/assets/rivet/avatar-qa.png';
import avatarRivet from '@shipwright/tokens/assets/rivet/avatar-rivet.png';
import mascotBackend from '@shipwright/tokens/assets/rivet/mascot-backend.png';
import mascotDesign from '@shipwright/tokens/assets/rivet/mascot-design.png';
import mascotDevops from '@shipwright/tokens/assets/rivet/mascot-devops.png';
import mascotMarketing from '@shipwright/tokens/assets/rivet/mascot-marketing.png';
import mascotMobile from '@shipwright/tokens/assets/rivet/mascot-mobile.png';
import mascotProduct from '@shipwright/tokens/assets/rivet/mascot-product.png';
import mascotQa from '@shipwright/tokens/assets/rivet/mascot-qa.png';
import mascotRivet from '@shipwright/tokens/assets/rivet/mascot-rivet.png';
import { ChevronsUpDown, X } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { useEffect } from 'react';
import { cx } from '../lib/format';
import { tokenVar } from '../lib/theme';
import { BrandIcon } from './BrandIcon';
import { StickyHeader } from './StickyHeader';

export const AVATARS: Record<string, string> = {
  rivet: avatarRivet,
  product: avatarProduct,
  design: avatarDesign,
  qa: avatarQa,
  mobile: avatarMobile,
  backend: avatarBackend,
  devops: avatarDevops,
  marketing: avatarMarketing,
};

export const TEAM_DOT: Record<string, string> = {
  rivet: 'bg-ink',
  product: 'bg-research',
  design: 'bg-plan',
  qa: 'bg-qa',
  mobile: 'bg-dev',
  backend: 'bg-backend',
  devops: 'bg-ship',
  marketing: 'bg-mkt',
};

/** Transparent mascots, drawn over the team's soft colour so avatars follow the theme. */
const MASCOTS: Record<string, string> = {
  rivet: mascotRivet,
  product: mascotProduct,
  design: mascotDesign,
  qa: mascotQa,
  mobile: mascotMobile,
  backend: mascotBackend,
  devops: mascotDevops,
  marketing: mascotMarketing,
};

/** Mascot width, left and top in % of the avatar, fitted to the Pencil avatar components (and AVATARS). */
const MASCOT_FIT: Record<string, [number, number, number]> = {
  rivet: [210.4, -58.3, -47.4],
  product: [194.8, -47.4, -40.6],
  design: [196.4, -50.0, -41.1],
  qa: [210.9, -55.2, -48.4],
  mobile: [208.3, -54.2, -47.4],
  backend: [186.5, -43.2, -36.5],
  devops: [186.5, -43.2, -35.4],
  marketing: [105.7, -2.6, 4.2],
};

/** Rivet in a team outfit, on the team's soft colour (dark tints in the dark theme, as in the frames). Any size. */
export function Mascot({ team = 'rivet', size = 28, label = '' }: { team?: string; size?: number; label?: string }) {
  const t = team in MASCOTS ? (team as keyof typeof teamSoftToken) : 'rivet';
  const [w, left, top] = MASCOT_FIT[t]!;
  return (
    <span
      className="relative inline-block shrink-0 overflow-hidden rounded-full"
      style={{ width: size, height: size, minWidth: size, background: tokenVar(teamSoftToken[t]) }}
    >
      <img
        src={MASCOTS[t]}
        alt={label}
        // Tailwind's base caps img at max-width 100% with height auto: set both sides explicitly.
        className="absolute max-w-none"
        style={{ width: `${w}%`, height: `${w}%`, left: `${left}%`, top: `${top}%` }}
        draggable={false}
      />
    </span>
  );
}

/** Rivet as a team avatar (below 24px, a team dot). Rivet never replaces text: pass the role name next to it. */
export function Avatar({ team = 'rivet', size = 28 }: { team?: string; size?: number }) {
  if (size < 24) return <span className={cx('inline-block size-2 rounded-full', TEAM_DOT[team] ?? 'bg-ink')} />;
  return <Mascot team={team} size={size} />;
}

/**
 * Design primitives. Every value here is copied from the Pencil frames (pencil-new.pen):
 * panels are surface, 1px border, radius 8; section headers 14px semibold at 14/18 padding;
 * table heads 11px medium ink-3 on the page colour; small buttons 12px medium at 6/11.
 */
export function Panel({
  children,
  className,
  ...rest
}: {
  children: ReactNode;
  className?: string;
  'data-testid'?: string;
}) {
  return (
    <section {...rest} className={cx('min-w-0 overflow-hidden rounded-xl border border-border bg-surface', className)}>
      {children}
    </section>
  );
}

export function PanelHeader({
  title,
  count,
  sub,
  actions,
  divider,
  className,
}: {
  title: ReactNode;
  count?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  divider?: boolean;
  className?: string;
}) {
  return (
    <header
      className={cx(
        'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-[18px] py-[14px]',
        divider && 'border-b border-border',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="m-0 text-base font-semibold text-ink">{title}</h3>
        {count !== undefined && <span className="font-mono text-xs text-ink-3">{count}</span>}
        {sub && <span className="text-xs text-ink-3">{sub}</span>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </header>
  );
}

/** Grey column-header row: 11px medium ink-3 on the page colour, bordered top and bottom. */
export function TableHead({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        'flex items-center gap-4 border-y border-border bg-bg px-[18px] py-2 text-xs font-medium text-ink-3',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** One white strip of figures split by hairlines (Home summary, Accounts overview). */
export function Strip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx('grid overflow-hidden rounded-xl border border-border bg-surface [&>*]:border-border', className)}
    >
      {children}
    </div>
  );
}

export function StripCell({
  label,
  value,
  sub,
  tone,
  size = 'lg',
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  tone?: 'dev' | 'qa' | 'research' | 'plan';
  size?: 'lg' | 'md';
}) {
  const toneCls = { dev: 'text-dev', qa: 'text-qa', research: 'text-research', plan: 'text-plan' };
  return (
    <div
      className={cx(
        'flex min-w-0 flex-col gap-1 border-r border-b px-[18px] py-[14px]',
        size === 'md' && 'gap-[3px] px-4',
      )}
    >
      <div className="truncate text-sm text-ink-2">{label}</div>
      <div
        className={cx(
          'font-semibold tabular-nums',
          size === 'lg' ? 'text-kpi' : 'text-2xl',
          tone ? toneCls[tone] : 'text-ink',
        )}
      >
        {value}
      </div>
      {sub && <div className="truncate text-xs text-ink-3">{sub}</div>}
    </div>
  );
}

/** Settings-style page heading: 20px title, 12/17 description, medium buttons on the right. */
/**
 * A page title row. `sticky` pins it (and `children`, e.g. the page's tab row) under the top bar while the page
 * scrolls (StickyHeader).
 */
export function Heading({
  title,
  sub,
  actions,
  sticky = false,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  sticky?: boolean;
  children?: ReactNode;
}) {
  const row = (
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex min-w-[260px] flex-1 flex-col gap-1">
        <h1 className="m-0 text-xl font-semibold text-ink">{title}</h1>
        {sub && <p className="m-0 max-w-[760px] text-sm leading-[17px] text-ink-2">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </div>
  );
  if (sticky)
    return (
      <StickyHeader className={cx('flex flex-col gap-4', children ? 'pb-0' : 'pb-3')}>
        {row}
        {children}
      </StickyHeader>
    );
  return children ? (
    <div className="flex flex-col gap-4">
      {row}
      {children}
    </div>
  ) : (
    row
  );
}

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx('text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3', className)}>{children}</div>
  );
}

/** 26px square icon button (pause / re-run / stop in tables). */
export function IconBtn({
  children,
  label,
  outlined = true,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; outlined?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cx(
        'inline-flex size-[26px] shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-40',
        outlined && 'border border-border bg-surface',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** Small square-cornered status tag (document states, counts): 11px medium at 2/6, radius 4. */
export function Tag({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium',
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** 16px provider mark: Claude Code, Codex, OpenCode, a free provider (./BrandIcon). */
export function ProviderGlyph({ provider, size = 16 }: { provider: string; size?: number }) {
  return <BrandIcon id={provider} size={size} />;
}

export function Card({
  title,
  actions,
  children,
  className,
  pad = true,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  pad?: boolean;
}) {
  return (
    <Panel className={className}>
      {(title || actions) && <PanelHeader title={title} actions={actions} divider />}
      <div className={pad ? 'px-[18px] py-4' : 'overflow-x-auto'}>{children}</div>
    </Panel>
  );
}

type Tone = 'neutral' | 'research' | 'plan' | 'dev' | 'qa' | 'ship' | 'backend' | 'mkt' | 'outline';
const TONES: Record<Tone, string> = {
  neutral: 'bg-sunken text-ink-2',
  research: 'bg-research-soft text-research',
  plan: 'bg-plan-soft text-plan',
  dev: 'bg-dev-soft text-dev',
  qa: 'bg-qa-soft text-qa',
  ship: 'bg-ink text-on-ink',
  backend: 'bg-backend-soft text-backend',
  mkt: 'bg-mkt-soft text-mkt',
  outline: 'border border-border-strong text-ink-2',
};

export function Pill({ tone = 'neutral', children, dot }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-[5px] whitespace-nowrap rounded-[10px] px-[7px] py-0.5 text-xs font-medium',
        TONES[tone],
      )}
    >
      {dot && <span className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

export const STATE_TONE: Record<string, Tone> = {
  queued: 'outline',
  starting: 'plan',
  running: 'plan',
  pausing: 'research',
  paused: 'research',
  waiting: 'research',
  blocked: 'research',
  stopped: 'neutral',
  ended: 'qa',
  failed: 'dev',
  interrupted: 'research',
  healthy: 'qa',
  cooling: 'research',
  retrying: 'plan',
  expired: 'dev',
  ok: 'qa',
  warn: 'research',
  missing: 'dev',
  error: 'dev',
};

export function StatePill({ state }: { state: string }) {
  const label = state === 'ended' ? 'Done' : state[0]!.toUpperCase() + state.slice(1);
  return (
    <Pill tone={STATE_TONE[state] ?? 'neutral'} dot>
      {label}
    </Pill>
  );
}

type BtnKind = 'primary' | 'secondary' | 'ghost' | 'danger';
export function Button({
  kind = 'secondary',
  size = 'sm',
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: BtnKind; size?: 'sm' | 'md' }) {
  const k: Record<BtnKind, string> = {
    primary: 'border border-ink bg-ink text-on-ink hover:bg-ink/90',
    secondary: 'border border-border-strong bg-surface text-ink hover:bg-sunken',
    ghost: 'border border-transparent text-ink-2 hover:bg-sunken hover:text-ink',
    danger: 'border border-dev-line bg-surface text-ink hover:bg-dev-soft',
  };
  return (
    <button
      type="button"
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'px-[11px] py-[5px] text-sm' : 'px-[14px] py-[7px] text-md',
        k[kind],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Meter({
  pct,
  tone,
  className,
}: {
  pct: number;
  tone?: 'auto' | 'plan' | 'qa' | 'research' | 'dev';
  className?: string;
}) {
  const p = Math.max(0, Math.min(100, pct));
  const fixed: Record<string, string> = { plan: 'bg-plan', qa: 'bg-qa', research: 'bg-research', dev: 'bg-dev' };
  const color = tone && tone !== 'auto' ? fixed[tone] : p >= 90 ? 'bg-dev' : p >= 75 ? 'bg-research' : 'bg-qa';
  return (
    <div className={cx('h-1 w-full overflow-hidden rounded-xs bg-sunken', className)}>
      <div className={cx('h-full rounded-xs', color)} style={{ width: `${p}%` }} />
    </div>
  );
}

export function Kpi({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-surface px-[18px] py-[14px]">
      <div className="text-sm text-ink-2">{label}</div>
      <div className="text-kpi font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-ink-3">{sub}</div>}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-medium text-ink-2">{label}</span>
      {children}
      {hint && <span className="text-2xs text-ink-3">{hint}</span>}
    </label>
  );
}

export const inputCls =
  'h-8 rounded-lg border border-border-strong bg-surface px-2.5 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-plan';

const SELECT_SIZE = {
  xs: 'h-6 rounded-md pl-1.5 pr-5 text-xs',
  sm: 'h-[26px] rounded-md pl-2 pr-6 text-sm',
  md: 'h-8 rounded-lg pl-2.5 pr-7 text-sm',
  lg: 'h-[34px] rounded-lg pl-3 pr-7 text-md font-medium',
} as const;

/**
 * The one dropdown: a native <select> dressed as a themed field with an up-down chevron. The popup follows the
 * theme (color-scheme + option colours, see styles.css), so dark mode never shows a white native menu.
 * `wrapClassName` sizes the field (width); `onValue` hands back the chosen value.
 */
export function Select({
  size = 'md',
  className,
  wrapClassName,
  onValue,
  onChange,
  children,
  ...rest
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & {
  size?: keyof typeof SELECT_SIZE;
  wrapClassName?: string;
  onValue?: (v: string) => void;
}) {
  return (
    <div className={cx('relative shrink-0', wrapClassName)}>
      <select
        {...rest}
        onChange={(e) => {
          onChange?.(e);
          onValue?.(e.target.value);
        }}
        className={cx(
          'w-full cursor-pointer appearance-none truncate border border-border-strong bg-surface py-0 text-ink outline-none transition-colors hover:border-ink-3 focus:border-plan disabled:cursor-not-allowed disabled:opacity-50',
          SELECT_SIZE[size],
          className,
        )}
      >
        {children}
      </select>
      <ChevronsUpDown
        size={size === 'xs' ? 11 : 13}
        className={cx(
          'pointer-events-none absolute top-1/2 -translate-y-1/2 text-ink-3',
          size === 'xs' ? 'right-1.5' : 'right-2.5',
        )}
      />
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative h-5 w-9 shrink-0 rounded-full transition-colors',
        checked ? 'bg-ink' : 'bg-border-strong',
      )}
    >
      <span
        className={cx(
          'absolute top-0.5 size-4 rounded-full shadow-sm transition-all',
          // Pencil: on = ink track with an on-ink knob; off = border-strong track with a white knob in both themes.
          // raw-colour: the off knob is white in the dark theme too (frame), so it is not the surface token.
          checked ? 'left-[18px] bg-on-ink' : 'left-0.5 bg-white',
        )}
      />
    </button>
  );
}

export function Modal({
  open,
  onClose,
  title,
  sub,
  children,
  footer,
  width = 760,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  sub?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-scrim p-3 sm:p-6 lg:p-10"
      onMouseDown={onClose}
    >
      <div
        // Title and footer stay put; a long body (a step log, a long form) scrolls on its own inside the window.
        className="flex max-h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-modal"
        style={{ maxWidth: width }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-border px-5 py-4">
          <Avatar team="rivet" size={40} />
          <div>
            <h2 className="m-0 text-base font-semibold">{title}</h2>
            {sub && <p className="m-0 mt-0.5 text-xs text-ink-2">{sub}</p>}
          </div>
          <button
            type="button"
            className="ml-auto rounded p-1 text-ink-3 hover:bg-sunken"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
        {footer && (
          <footer className="flex shrink-0 items-center gap-2 border-t border-border px-5 py-3">{footer}</footer>
        )}
      </div>
    </div>
  );
}

export function Empty({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center">
      <Avatar team="rivet" size={52} />
      <div className="text-md font-semibold">{title}</div>
      {body && <div className="max-w-md text-xs text-ink-2">{body}</div>}
      {action}
    </div>
  );
}

export function Code({ children }: { children: ReactNode }) {
  return (
    <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-night px-3 py-2.5 font-mono text-xs leading-relaxed text-night-ink">
      {children}
    </pre>
  );
}

export function PageHeader({
  eyebrow,
  title,
  sub,
  actions,
}: {
  eyebrow?: string;
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-end gap-4">
      <div>
        {eyebrow && <div className="mb-1 text-2xs font-semibold uppercase tracking-wide text-ink-3">{eyebrow}</div>}
        <h1 className="m-0 text-xl font-semibold">{title}</h1>
        {sub && <p className="m-0 mt-1 max-w-3xl text-sm leading-[17px] text-ink-2">{sub}</p>}
      </div>
      <div className="ml-auto flex items-center gap-2">{actions}</div>
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
}: {
  value: T;
  onChange: (v: T) => void;
  items: { id: T; label: ReactNode }[];
}) {
  return (
    <div className="flex gap-1 border-b border-border">
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          onClick={() => onChange(i.id)}
          className={cx(
            '-mb-px border-b-2 px-3 py-2 text-sm font-medium',
            value === i.id ? 'border-ink text-ink' : 'border-transparent text-ink-2 hover:text-ink',
          )}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}
