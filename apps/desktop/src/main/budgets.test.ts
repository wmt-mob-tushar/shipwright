import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { budgetBlock, budgetState, checkBudgetAlerts } from './budgets';

const setup = () => {
  const store = new Store(':memory:');
  const app = store.registerApp({ name: 'Stillpoint', path: '/tmp/sp', budgetUsd: 10 });
  const spend = (usd: number, appId: string | null = app.id) =>
    store.addSpend({
      appId,
      provider: 'claude',
      model: 'sonnet',
      freshTokens: 1,
      cacheTokens: 0,
      outputTokens: 0,
      costUsd: usd,
    });
  return { store, app, spend };
};

describe('budgets', () => {
  it('alerts once at the line and once at the cap, per budget and month', () => {
    const { store, app, spend } = setup();
    store.setSetting('budget.monthUsd', 100);
    spend(8.5);
    expect(budgetState(store).apps.find((a) => a.id === app.id)?.level).toBe('alert');
    expect(checkBudgetAlerts(store)).toEqual([`${app.id}.alert`]);
    expect(checkBudgetAlerts(store)).toEqual([]); // once
    spend(2);
    expect(checkBudgetAlerts(store)).toEqual([`${app.id}.over`]);
    expect(store.notifications(5)[0]?.text).toMatch(/reached its monthly budget: \$10\.50 of \$10/);
  });

  it('holds new pipeline work at a reached cap only while stop is on', () => {
    const { store, app, spend } = setup();
    store.setSetting('budget.monthUsd', 5);
    expect(budgetBlock(store, app.id)).toBeNull();
    spend(5, null);
    expect(budgetBlock(store, app.id)).toMatch(/monthly cap of \$5 is reached/);
    store.setSetting('budget.stopAtCap', false);
    expect(budgetBlock(store, app.id)).toBeNull();
    store.setSetting('budget.stopAtCap', true);
    store.setSetting('budget.monthUsd', 500);
    store.setAppBudget(app.id, 0); // no app budget: only the monthly cap applies
    expect(budgetBlock(store, app.id)).toBeNull();
  });
});
