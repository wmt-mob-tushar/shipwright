/**
 * Settings › Budgets: the monthly cap for all apps, each app's own monthly budget, the alert line, and whether the
 * pipeline holds new work once a cap is reached. Alerts go out once per month per budget and level.
 */
import type { Store } from '@shipwright/store';

export interface BudgetRules {
  /** All apps together, per calendar month. */
  monthUsd: number;
  /** Alert when a budget passes this share (percent). */
  alertPct: number;
  /** At 100%: the pipeline starts no new steps until the next month or a higher budget. Running steps finish. */
  stopAtCap: boolean;
}

export const DEFAULT_BUDGET: BudgetRules = { monthUsd: 150, alertPct: 80, stopAtCap: true };

export function budgetRules(store: Store): BudgetRules {
  return {
    monthUsd: store.getSetting<number>('budget.monthUsd', DEFAULT_BUDGET.monthUsd) ?? DEFAULT_BUDGET.monthUsd,
    alertPct: store.getSetting<number>('budget.alertPct', DEFAULT_BUDGET.alertPct) ?? DEFAULT_BUDGET.alertPct,
    stopAtCap: store.getSetting<boolean>('budget.stopAtCap', DEFAULT_BUDGET.stopAtCap) !== false,
  };
}

export const monthOf = (now = new Date()) => now.toISOString().slice(0, 7);

export type BudgetLevel = 'ok' | 'alert' | 'over';
const levelOf = (spent: number, cap: number, alertPct: number): BudgetLevel =>
  cap <= 0 ? 'ok' : spent >= cap ? 'over' : (spent / cap) * 100 >= alertPct ? 'alert' : 'ok';

/** This month's spend against every budget. */
export function budgetState(store: Store, now = new Date()) {
  const rules = budgetRules(store);
  const since = `${monthOf(now)}-01`;
  const all = store.spend({ since }).costUsd;
  return {
    rules,
    month: monthOf(now),
    total: { spent: all, cap: rules.monthUsd, level: levelOf(all, rules.monthUsd, rules.alertPct) },
    apps: store.apps().map((a) => {
      const spent = store.spend({ since, appId: a.id }).costUsd;
      return {
        id: a.id,
        name: a.name,
        color: a.color,
        status: a.status,
        budget: a.budgetUsd,
        spent,
        level: levelOf(spent, a.budgetUsd, rules.alertPct),
      };
    }),
  };
}

/** Why the pipeline must not start new work for this app now (a reached cap with stop on), or null. */
export function budgetBlock(store: Store, appId: string, now = new Date()): string | null {
  const s = budgetState(store, now);
  if (!s.rules.stopAtCap) return null;
  if (s.total.level === 'over')
    return `the monthly cap of $${s.total.cap.toFixed(0)} is reached ($${s.total.spent.toFixed(2)} spent)`;
  const a = s.apps.find((x) => x.id === appId);
  if (a?.level === 'over')
    return `its monthly budget of $${a.budget.toFixed(0)} is reached ($${a.spent.toFixed(2)} spent)`;
  return null;
}

/** Sends each budget's alert and cap notice once a month. Returns what it sent (for tests). */
export function checkBudgetAlerts(store: Store, now = new Date()): string[] {
  const s = budgetState(store, now);
  const sent: string[] = [];
  const once = (key: string, appId: string | null, text: string) => {
    const k = `budget.alerted.${s.month}.${key}`;
    if (store.getSetting<boolean>(k, false)) return;
    store.setSetting(k, true);
    store.notify({ appId, source: 'Budgets', text, link: '/settings/budgets' });
    sent.push(key);
  };
  const stop = s.rules.stopAtCap ? ' New pipeline steps wait until next month or a higher budget.' : '';
  if (s.total.level !== 'ok')
    once(
      `all.${s.total.level}`,
      null,
      s.total.level === 'over'
        ? `All apps reached the monthly cap: $${s.total.spent.toFixed(2)} of $${s.total.cap.toFixed(0)}.${stop}`
        : `All apps are at ${Math.round((s.total.spent / s.total.cap) * 100)}% of the monthly cap ($${s.total.spent.toFixed(2)} of $${s.total.cap.toFixed(0)}).`,
    );
  for (const a of s.apps)
    if (a.level !== 'ok' && a.status !== 'stopped')
      once(
        `${a.id}.${a.level}`,
        a.id,
        a.level === 'over'
          ? `${a.name} reached its monthly budget: $${a.spent.toFixed(2)} of $${a.budget.toFixed(0)}.${stop}`
          : `${a.name} is at ${Math.round((a.spent / a.budget) * 100)}% of its monthly budget ($${a.spent.toFixed(2)} of $${a.budget.toFixed(0)}).`,
      );
  return sent;
}
