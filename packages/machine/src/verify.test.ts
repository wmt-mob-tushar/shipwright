import { describe, expect, it } from 'vitest';
import type { Exec } from './index';
import { noEmail, regressions, type VerifyEvent, verifyMachine } from './verify';

const collect = async (gen: AsyncGenerator<VerifyEvent>) => {
  const out: VerifyEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
};

describe('startup verification', () => {
  const exec: Exec = async (cmd, args) => {
    if (cmd.endsWith('claude')) return { ok: true, stdout: '2.1.341 (Claude Code)\n', stderr: '' };
    if (cmd.endsWith('git') && args[0] === '--version') return { ok: true, stdout: 'git version 2.43.0', stderr: '' };
    if (cmd.endsWith('git')) return { ok: true, stdout: 'Dev\n', stderr: '' };
    return { ok: false, stdout: '', stderr: 'nope' };
  };
  const files = new Set(['/bin/claude', '/bin/git', '/home/u/.claude/.credentials.json']);
  const ctx = {
    exec,
    home: '/home/u',
    path: '/bin',
    exists: (p: string) => files.has(p),
    logins: [
      {
        id: 'acc_1',
        provider: 'claude',
        label: 'Work Max (dev@example.com)',
        configDir: '/home/u/.claude',
        health: 'healthy',
      },
      { id: 'acc_2', provider: 'codex', label: 'Codex', configDir: '/home/u/.codex', health: 'healthy' },
    ],
    keychain: () => true,
    freeBytes: async () => 50 * 1024 ** 3,
    skipped: ['flutter'],
  };

  it('streams a plan, then checking and result for every step, then a summary', async () => {
    const events = await collect(verifyMachine(ctx));
    expect(events[0]?.type).toBe('plan');
    const plan = events[0] as Extract<VerifyEvent, { type: 'plan' }>;
    expect(plan.steps.map((s) => s.id)).toEqual([
      'claude',
      'codex',
      'gemini',
      'login:acc_1',
      'login:acc_2',
      'adb',
      'flutter',
      'pencil',
      'codegraph',
      'rtk',
      'git',
      'keychain',
      'disk',
    ]);
    const results = events.filter((e) => e.type === 'result') as Extract<VerifyEvent, { type: 'result' }>[];
    expect(results).toHaveLength(plan.steps.length);
    const by = Object.fromEntries(results.map((r) => [r.id, r]));
    expect(by.claude?.line).toBe('claude 2.1.341 · signed in as Work Max (‹email hidden›)');
    expect(by.claude?.status).toBe('ok');
    expect(by.codex?.status).toBe('fail');
    expect(by.codex?.line).toContain('codex not installed — install: npm install -g @openai/codex');
    expect(by['login:acc_2']?.status).toBe('fail');
    expect(by['login:acc_2']?.action?.kind).toBe('sign-in');
    expect(by.flutter?.status).toBe('skip');
    // Device QA is built in: no MobPilot API or emulator check any more.
    expect(plan.steps.some((x) => /mobpilot|emulator/i.test(`${x.id} ${x.label}`))).toBe(false);
    expect(by.git?.line).toBe('git 2.43.0 · commit identity set');
    expect(by.disk?.line).toBe('disk · 50 GB free');
    expect(JSON.stringify(events)).not.toContain('example.com');
    // A "checking" line precedes every result that ran.
    const checking = events.filter((e) => e.type === 'checking');
    expect(checking).toHaveLength(plan.steps.length - 1);
    expect(events.at(-1)).toMatchObject({ type: 'done', skip: 1 });
  });

  it('stops between steps when aborted', async () => {
    const ac = new AbortController();
    const out: VerifyEvent[] = [];
    for await (const e of verifyMachine(ctx, ac.signal)) {
      out.push(e);
      if (e.type === 'result') ac.abort();
    }
    expect(out.filter((e) => e.type === 'result')).toHaveLength(1);
    expect(out.some((e) => e.type === 'done')).toBe(false);
  });

  it('flags only checks that went from green to red', () => {
    expect(regressions({ a: 'ok', b: 'warn', c: 'ok' }, { a: 'fail', b: 'fail', c: 'ok' })).toEqual(['a']);
    expect(regressions({ a: 'ok' }, { a: 'fail' }, ['a'])).toEqual([]);
  });

  it('hides emails in labels', () => {
    expect(noEmail('me (a.b+c@mail.co.uk)')).toBe('me (‹email hidden›)');
  });
});
