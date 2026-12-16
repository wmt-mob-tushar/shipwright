/**
 * Settings › Notifications: which notifications also become desktop alerts. The in-app feed always shows all of
 * them; this only decides what pops up on the desktop, and whether it makes a sound.
 */
import type { Store } from '@shipwright/store';

export interface NotifyPrefs {
  /** all: every notification; important: what needs you or went wrong; off: in-app only. */
  desktop: 'all' | 'important' | 'off';
  /** No desktop alerts between these local times (HH:MM), e.g. 22:00 → 08:00. Null: never quiet. */
  quiet: { from: string; to: string } | null;
  /** Alerts without a sound. */
  silent: boolean;
}

export const DEFAULT_NOTIFY: NotifyPrefs = { desktop: 'all', quiet: null, silent: false };

export function notifyPrefs(store: Store): NotifyPrefs {
  const saved = store.getSetting<Partial<NotifyPrefs> | null>('notify.prefs', null) ?? {};
  // The older on/off switch still counts: off stays off.
  const legacyOff = store.getSetting<boolean>('notify.desktop', true) === false;
  return { ...DEFAULT_NOTIFY, ...saved, ...(legacyOff && !saved.desktop ? { desktop: 'off' as const } : {}) };
}

/** Something you must act on, or that went wrong: gates, Needs you, failures, limits, budgets. */
export function isImportant(n: { source: string; text: string; link?: string | null }): boolean {
  if (['Budgets', 'Doctor'].includes(n.source)) return true;
  if (n.link && /\/gate\/|\/needs|settings\/budgets/.test(n.link)) return true;
  return /\b(waiting|waits for you|needs you|approve|G[2-7]\b|failed|blocked|reached|can't|cannot|error|expired|stopped|install)\b/i.test(
    n.text,
  );
}

const minutes = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** True while the quiet hours are on (they may cross midnight). */
export function inQuietHours(quiet: NotifyPrefs['quiet'], now = new Date()): boolean {
  if (!quiet) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  const from = minutes(quiet.from);
  const to = minutes(quiet.to);
  if (from === to) return false;
  return from < to ? t >= from && t < to : t >= from || t < to;
}

/** Whether this notification should also pop up on the desktop now. */
export function desktopAlert(
  n: { source: string; text: string; link?: string | null },
  prefs: NotifyPrefs,
  now = new Date(),
): boolean {
  if (prefs.desktop === 'off') return false;
  if (inQuietHours(prefs.quiet, now)) return false;
  return prefs.desktop === 'all' || isImportant(n);
}
