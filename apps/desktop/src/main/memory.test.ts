import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { createKnowledge } from './knowledge';
import { createMemory } from './memory';

const row = (over: Partial<SessionRow>): SessionRow =>
  ({
    id: 'ses_1',
    appId: null,
    role: 'mobile-dev',
    task: 't',
    cli: 'claude',
    accountId: 'a',
    model: 'sonnet',
    effort: 'low',
    cwd: '/tmp',
    pid: null,
    state: 'ended',
    parentId: null,
    lineage: 'new',
    cliSessionId: null,
    turns: 0,
    freshTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    startedAt: new Date().toISOString(),
    lastEventAt: new Date().toISOString(),
    transcriptPath: null,
    summary: null,
    command: '',
    ...over,
  }) as SessionRow;

const usage = { input: 10, output: 5, cacheRead: 0, costUsd: 0 };

describe('prompt-cache warmth', () => {
  it('defaults to one hour for Claude -p and follows the reported 5m/1h split', () => {
    const store = new Store(':memory:');
    const m = createMemory({ store, home: mkdtempSync(join(tmpdir(), 'h-')), resolveBin: () => null });
    const s = row({ id: 'ses_a' });
    expect(m.ttlMs(s)).toBe(60 * 60_000);
    m.onUsage(s, { ...usage, cacheWrite: 500, cacheWrite1h: 0, splitKnown: true });
    expect(m.ttlMs(s)).toBe(5 * 60_000);
    m.onUsage(s, { ...usage, cacheWrite: 500, cacheWrite1h: 500, splitKnown: true });
    expect(m.ttlMs(s)).toBe(60 * 60_000);
    // No split reported: keep what we know.
    m.onUsage(s, { ...usage, cacheWrite: 500, cacheWrite1h: 0, splitKnown: false });
    expect(m.ttlMs(s)).toBe(60 * 60_000);
    expect(m.ttlMs(row({ id: 'ses_c', cli: 'codex' }))).toBe(5 * 60_000);
  });
});

describe('product memory in context packs', () => {
  it('gives every session, in the app folder or a module worktree, the research, features, PRD and design', () => {
    const store = new Store(':memory:');
    const home = mkdtempSync(join(tmpdir(), 'h-'));
    const dir = mkdtempSync(join(tmpdir(), 'app-'));
    const wt = join(dir, '.shipwright', 'worktrees', 'credits');
    for (const root of [dir, wt]) {
      const put = (rel: string, text: string) => {
        mkdirSync(join(root, rel, '..'), { recursive: true });
        writeFileSync(join(root, rel), text);
      };
      put('docs/02-research/verdict.md', '# Verdict\n\nRenters want their real room kept.\n');
      put('docs/03-features/backlog.md', '# Features\n\n| F-01 | Room type | 82 | must |\n');
      put('docs/03-prd.md', '# PRD\n\n## Scope\nPhoto, style, redesign.\n');
      put('docs/06-design/design-system.md', '# Design system\n\nTerracotta action colour.\n');
      put('docs/05-modules/credits.md', '---\nid: credits\n---\n# credits\n\nWallet and paywall.\n');
    }
    const app = store.registerApp({ name: 'Room', path: dir });
    const m = createMemory({ store, home, resolveBin: () => null });
    for (const cwd of [dir, wt]) {
      const text = m.contextPack({
        sessionId: `s-${cwd.length}`,
        appId: app.id,
        role: 'mobile-dev',
        task: 'P5 Build · Develop · credits',
        cwd,
      });
      expect(text).toContain('Renters want their real room kept.');
      expect(text).toContain('F-01 | Room type');
      expect(text).toContain('Photo, style, redesign.');
      expect(text).toContain('Terracotta action colour.');
      expect(text).toContain('Wallet and paywall.');
    }
  });
});

describe('shared knowledge in context packs', () => {
  it('gives a module worktree session the blueprint pointer, counts it, and keeps the pack in budget', () => {
    const store = new Store(':memory:');
    const home = mkdtempSync(join(tmpdir(), 'h-'));
    const knowledge = createKnowledge({ home, claudeSkillsDir: null });
    const other = mkdtempSync(join(tmpdir(), 'a-'));
    mkdirSync(join(other, 'docs/05-modules'), { recursive: true });
    writeFileSync(
      join(other, 'docs/05-modules/login.md'),
      '# Login\n\n## Scope\nEmail sign-in.\n\n## Acceptance criteria\n- AC-login-01 ok\n',
    );
    knowledge.writeBlueprint({
      appId: 'app_old',
      appName: 'Old',
      appPath: other,
      module: { id: 'login', file: 'docs/05-modules/login.md' },
      commit: 'abc',
      stack: 'flutter',
    });
    const dir = mkdtempSync(join(tmpdir(), 'b-'));
    const app = store.registerApp({ name: 'New', path: dir });
    const m = createMemory({ store, home, resolveBin: () => null, knowledge });
    const text = m.contextPack({
      sessionId: 's1',
      appId: app.id,
      role: 'mobile-dev',
      task: 'P5 Build · Develop · auth',
      cwd: join(dir, '.shipwright', 'worktrees', 'auth'),
    });
    expect(text).toContain('## Shared knowledge from earlier apps');
    expect(text).toContain(join(home, 'shared', 'blueprints', 'auth', 'app_old.md'));
    expect(store.cacheSavings({ since: '2000-01-01', appId: app.id }).shared?.hits).toBe(1);
    store.setSetting('cache.shared', false);
    expect(
      m.contextPack({
        sessionId: 's2',
        appId: app.id,
        role: 'mobile-dev',
        task: 'P5 Build · Develop · auth',
        cwd: join(dir, 'x'),
      }),
    ).toBeNull();
  });
});
