import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_STACK } from '@shipwright/library';
import { describe, expect, it } from 'vitest';
import { intakeChoices, scaffoldApp } from './newapp';

const base = {
  name: 'Stillpoint',
  idea: 'A focus timer that blocks distracting apps and keeps a streak.',
  references: '',
  discovery: true,
  stack: DEFAULT_STACK,
  database: null,
  platforms: { android: true, ios: false },
};

describe('intake: login, money and brand', () => {
  it("writes the owner's sign-in, money and brand choices into the intake", () => {
    const dir = scaffoldApp({
      ...base,
      parentDir: mkdtempSync(join(tmpdir(), 'na-')),
      signIn: ['google', 'apple', 'guest'],
      money: { model: 'freemium-subscription', monthly: '$4.99', yearly: '$29.99', trialDays: 7 },
      brand: { tone: 'calm, minimal', colors: 'deep teal, no red' },
    });
    const intake = readFileSync(join(dir, 'docs/00-intake.md'), 'utf8');
    expect(intake).toMatch(/^sign_in: \[google, apple, guest\]$/m);
    expect(intake).toMatch(/^monetization: freemium-subscription$/m);
    expect(intake).toContain(
      '**Money.** Freemium with a subscription: $4.99 a month, $29.99 a year, 7-day free trial.',
    );
    expect(intake).toContain('**Sign-in.** Google, Sign in with Apple, no account (guest).');
    expect(intake).toContain('**Brand.** Feels calm, minimal. Colours: deep teal, no red.');
    // Front matter stays valid: one block, closed before the title.
    expect(intake.split('\n---\n')[0]).toContain('admin_panel: auto');
  });

  it('leaves the choices to the agents when the owner skips them', () => {
    expect(intakeChoices({})).toEqual({ front: '', body: '' });
    const dir = scaffoldApp({ ...base, parentDir: mkdtempSync(join(tmpdir(), 'na-')) });
    const intake = readFileSync(join(dir, 'docs/00-intake.md'), 'utf8');
    expect(intake).not.toMatch(/sign_in:|monetization:|\*\*Money\.\*\*/);
  });
});
