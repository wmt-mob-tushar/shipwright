import { describe, expect, it } from 'vitest';
import { clampText, summarizeAgentText } from './summarize';

/** The kind of reply users saw pasted whole into the bell and Needs-you cards. */
const BLOB = `## Objective
Wire the paywall screen to RevenueCat so the yearly plan can be bought from the onboarding flow, and keep the free tier usable without an account.

## Work State
- **Done:** \`PaywallScreen\` renders the three plans from \`offerings.current\`; restore purchases works on Android.
- **Blocked:** the iOS sandbox build fails at \`Purchases.configure\` because \`REVENUECAT_IOS_KEY\` is not set.
- Tests: 14 passing, 2 skipped (\`paywall_restore_test.dart\` needs a sandbox account).

\`\`\`dart
await Purchases.configure(PurchasesConfiguration(apiKey));
\`\`\`

## Next steps
1. Add the iOS key to the keychain.
2. Re-run the sandbox build and the [restore test](docs/qa/restore.md).

Resolve this item when the key is in place, then reply with "continue" so the build can resume and the G4 review can start on the paywall flow as planned for this milestone.`;

const ASKING = `## Status
The onboarding flow is built and all 22 widget tests pass.

## Question
Should the yearly plan show a 7-day free trial, or start billing right away? The design doc says both.

Resolve this item by answering in the chat.`;

describe('summarizeAgentText', () => {
  it('keeps a short plain notification whole', () => {
    const r = summarizeAgentText('Build finished. G5 is waiting for you.');
    expect(r).toEqual({
      summary: 'Build finished. G5 is waiting for you.',
      full: 'Build finished. G5 is waiting for you.',
      truncated: false,
    });
  });

  it('turns the long markdown blob into its first meaningful sentence', () => {
    const r = summarizeAgentText(BLOB);
    expect(r.summary.length).toBeLessThanOrEqual(160);
    expect(r.summary).toMatch(/^Wire the paywall screen to RevenueCat/);
    expect(r.summary).not.toMatch(/[#*`]|Objective|Resolve this item/);
    expect(r.truncated).toBe(true);
    // The full text drops markdown and code but keeps every line of prose.
    expect(r.full).toContain('Work State');
    expect(r.full).toContain('Blocked: the iOS sandbox build fails at Purchases.configure');
    expect(r.full).toContain('restore test');
    expect(r.full).not.toMatch(/```|\*\*|\]\(|Purchases\.configure\(Purchases/);
  });

  it("prefers the agent's question", () => {
    const r = summarizeAgentText(ASKING);
    expect(r.summary).toBe('Should the yearly plan show a 7-day free trial, or start billing right away?');
    expect(r.truncated).toBe(true);
  });

  it('clamps a single long paragraph at a word boundary', () => {
    const long = `The ${'very '.repeat(60)}long sentence without a stop`;
    const r = summarizeAgentText(long);
    expect(r.summary.length).toBeLessThanOrEqual(160);
    expect(r.summary.endsWith('…')).toBe(true);
    expect(r.summary).not.toMatch(/ …$/);
  });

  it('handles empty and null text', () => {
    expect(summarizeAgentText(null).summary).toBe('');
    expect(summarizeAgentText('   \n\n').truncated).toBe(false);
  });

  it('strips links, emphasis and list markers from short text', () => {
    expect(summarizeAgentText('- **Step failed:** see [the log](/agents/sessions?id=ses_1)').summary).toBe(
      'Step failed: see the log',
    );
  });

  it('respects a custom max', () => {
    expect(summarizeAgentText(BLOB, 60).summary.length).toBeLessThanOrEqual(60);
    expect(clampText('short', 60)).toBe('short');
  });
});
