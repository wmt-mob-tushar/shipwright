import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTIFY, desktopAlert, inQuietHours, isImportant } from './notifyprefs';

const at = (h: number, m = 0) => new Date(2026, 11, 14, h, m);

describe('notification preferences', () => {
  it('tells what needs you from what is just news', () => {
    expect(isImportant({ source: 'Rivet', text: 'Stillpoint: G2 waits for you' })).toBe(true);
    expect(isImportant({ source: 'Rivet', text: 'architect failed; retrying in 15 s' })).toBe(true);
    expect(isImportant({ source: 'Budgets', text: 'All apps are at 80% of the monthly cap' })).toBe(true);
    expect(isImportant({ source: 'Rivet', text: 'Stillpoint: module auth is merged' })).toBe(false);
  });
  it('keeps quiet hours, across midnight too', () => {
    const q = { from: '22:00', to: '08:00' };
    expect(inQuietHours(q, at(23))).toBe(true);
    expect(inQuietHours(q, at(7, 59))).toBe(true);
    expect(inQuietHours(q, at(8))).toBe(false);
    expect(inQuietHours({ from: '12:00', to: '13:00' }, at(12, 30))).toBe(true);
    expect(inQuietHours(null, at(3))).toBe(false);
  });
  it('alerts by mode', () => {
    const news = { source: 'Rivet', text: 'module auth is merged' };
    const gate = { source: 'Rivet', text: 'G3 waits for you' };
    expect(desktopAlert(news, DEFAULT_NOTIFY, at(12))).toBe(true);
    expect(desktopAlert(news, { ...DEFAULT_NOTIFY, desktop: 'important' }, at(12))).toBe(false);
    expect(desktopAlert(gate, { ...DEFAULT_NOTIFY, desktop: 'important' }, at(12))).toBe(true);
    expect(desktopAlert(gate, { ...DEFAULT_NOTIFY, desktop: 'off' }, at(12))).toBe(false);
    expect(desktopAlert(gate, { ...DEFAULT_NOTIFY, quiet: { from: '22:00', to: '08:00' } }, at(23))).toBe(false);
  });
});
