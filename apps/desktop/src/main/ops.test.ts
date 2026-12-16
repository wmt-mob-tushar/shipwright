import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Account, newId, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import {
  assetKind,
  imageSize,
  listAssets,
  parseDeviceRun,
  parseGitleaks,
  parseOsv,
  parseSecurityDoc,
  phaseOf,
  securityReport,
  tokenReport,
} from './ops';

const tmp = () => mkdtempSync(join(tmpdir(), 'ops-'));

describe('tokenReport', () => {
  const now = Date.parse('2026-12-07T15:00:00Z');
  const at = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();
  const seed = () => {
    const store = new Store(join(tmp(), 'db.sqlite'));
    store.upsertAccount(Account.parse({ id: 'acc_plan', kind: 'codex_login', label: 'Codex' }));
    const row = (p: Partial<SessionRow>): SessionRow => ({
      id: newId('ses_'),
      appId: 'app_a',
      role: 'mobile-dev',
      task: 'P5 Build · scanner',
      cli: 'claude',
      accountId: 'acc_key',
      model: 'sonnet',
      effort: 'medium',
      cwd: '/x',
      pid: null,
      state: 'ended',
      parentId: null,
      lineage: 'new',
      cliSessionId: null,
      turns: 1,
      freshTokens: 1000,
      cacheReadTokens: 9000,
      outputTokens: 200,
      costUsd: 1,
      startedAt: at(0),
      lastEventAt: at(0),
      transcriptPath: null,
      summary: null,
      command: '',
      ...p,
    });
    store.insertSession(row({}));
    store.insertSession(
      row({ task: 'P2 Research · market', role: 'analyst-a', model: 'opus', costUsd: 2, startedAt: at(2) }),
    );
    store.insertSession(
      row({
        task: 'P5 Build · tests',
        role: 'qa-tests',
        cli: 'codex',
        model: 'gpt-6.2-sol',
        accountId: 'acc_plan',
        costUsd: 0,
      }),
    );
    store.insertSession(row({ appId: 'app_b', task: 'hand-made', costUsd: 5 }));
    store.insertSession(row({ task: 'P3 PRD', costUsd: 9, startedAt: at(40) })); // outside the window
    return store;
  };

  it('totals, phases, models and roles for one app', () => {
    const r = tokenReport(seed(), { appId: 'app_a', days: 7, now });
    expect(r.totals.sessions).toBe(3);
    expect(r.totals.usd).toBe(3);
    expect(r.totals.sessionTokens).toBe(3 * 10_200);
    expect(r.totals.codexTokens).toBe(10_200);
    expect(r.daily).toHaveLength(7);
    expect(r.daily.at(-1)?.byPhase.P5).toBe(1);
    expect(r.daily.at(-3)?.byPhase.P2).toBe(2);
    expect(r.byPhase.find((p) => p.phase === 'P5')?.sessions).toBe(2);
    expect(r.byPhase.some((p) => p.phase === 'other')).toBe(false);
    expect(r.byModel[0]).toMatchObject({ model: 'opus', label: 'Opus 5.5', usd: 2, plan: false });
    expect(r.byModel.find((m) => m.model === 'gpt-6.2-sol')?.plan).toBe(true);
    expect(r.byRole.map((x) => x.role)).toEqual(['analyst-a', 'mobile-dev', 'qa-tests']);
  });

  it('every app when appId is null, with untagged sessions as other', () => {
    const r = tokenReport(seed(), { appId: null, days: 30, now });
    expect(r.totals.sessions).toBe(4);
    expect(r.byApp.map((a) => a.appId)).toEqual(['app_b', 'app_a']);
    expect(r.byPhase.find((p) => p.phase === 'other')?.usd).toBe(5);
  });

  it('reads the phase from the task', () => {
    expect(phaseOf('P4 Design · screens')).toBe('P4');
    expect(phaseOf('P9 nope')).toBe('other');
    expect(phaseOf('Fix the bug')).toBe('other');
  });
});

describe('security review', () => {
  it('parses severity sections with bullets and headings', () => {
    const f = parseSecurityDoc(`---
status: done
owner: security
---
# Security review

## High
- **Any member can read every household** — \`supabase/migrations/0007.sql\` policy is too broad. Fix: scope by household.

## Medium
### OTP endpoint has no rate limit
File: supabase/functions/send-otp/index.ts
Risk: brute force.

## Low
- Barcode lookup logs the full user id (lib/data/barcode_repo.dart:48). Fixed in merge 12.

## Summary
Nothing else.
`);
    expect(f.map((x) => [x.severity, x.title])).toEqual([
      ['high', 'Any member can read every household'],
      ['medium', 'OTP endpoint has no rate limit'],
      ['low', 'Barcode lookup logs the full user id (lib/data/barcode_repo.dart:48)'],
    ]);
    expect(f[0]?.file).toBe('supabase/migrations/0007.sql');
    expect(f[1]?.file).toBe('supabase/functions/send-otp/index.ts');
    expect(f[2]?.status).toBe('fixed');
  });

  it('parses a findings table and inline severities', () => {
    const f = parseSecurityDoc(`# Findings
| Severity | Finding | File | Fix |
|---|---|---|---|
| High | Service key in app | \`lib/env.dart\` | Move to keychain |
| Low | Verbose logs | lib/log.dart | Trim |

- **Medium**: Session token lasts 30 days in \`lib/core/auth/session.dart\`
`);
    expect(f.map((x) => x.severity)).toEqual(['high', 'low', 'medium']);
    expect(f[0]).toMatchObject({ title: 'Service key in app', file: 'lib/env.dart', detail: 'Move to keychain' });
    expect(f[2]?.file).toBe('lib/core/auth/session.dart');
  });

  it('reads gitleaks and osv-scanner output', () => {
    expect(parseGitleaks('[{"RuleID":"generic-api-key","File":"lib/env.dart","StartLine":3}]')).toEqual([
      { rule: 'generic-api-key', file: 'lib/env.dart', line: 3 },
    ]);
    expect(parseGitleaks('not json')).toEqual([]);
    const osv = parseOsv(`Scanning dir .
+-------------------------------------+------+-----------+---------+---------+-------------------+
| OSV URL                             | CVSS | ECOSYSTEM | PACKAGE | VERSION | SOURCE            |
+-------------------------------------+------+-----------+---------+---------+-------------------+
| https://osv.dev/GHSA-29mw-wpgm-hmr9 | 5.3  | npm       | lodash  | 4.17.20 | package-lock.json |
| https://osv.dev/GHSA-29mw-wpgm-hmr9 | 5.3  | npm       | lodash  | 4.17.20 | package-lock.json |
| https://osv.dev/GHSA-p6mc-m468-83gw | 7.4  | npm       | lodash  | 4.17.20 | package-lock.json |
+-------------------------------------+------+-----------+---------+---------+-------------------+`);
    expect(osv.map((v) => v.id)).toEqual(['GHSA-29mw-wpgm-hmr9', 'GHSA-p6mc-m468-83gw']);
    expect(osv[0]).toMatchObject({ pkg: 'lodash', version: '4.17.20', ecosystem: 'npm', score: '5.3' });
  });

  it('collects the doc, scan logs and security bugs of an app', () => {
    const dir = tmp();
    mkdirSync(join(dir, 'docs/08-bugs'), { recursive: true });
    mkdirSync(join(dir, '.shipwright/logs'), { recursive: true });
    writeFileSync(
      join(dir, 'docs/09-security.md'),
      '---\nstatus: done\n---\n## High\n- Open RLS in `supabase/x.sql`\n',
    );
    writeFileSync(
      join(dir, 'docs/08-bugs/sync-security-1.md'),
      '---\nstatus: open\nseverity: high\nmodule: sync\n---\n# Open RLS in supabase/x.sql\n',
    );
    writeFileSync(join(dir, 'docs/08-bugs/scan-crash.md'), '---\nstatus: open\n---\n# Crash\n');
    writeFileSync(join(dir, '.shipwright/logs/scan_secrets.log'), 'skipped: gitleaks not installed\n');
    writeFileSync(join(dir, '.shipwright/logs/scan_deps.log'), '$ osv-scanner\nNo issues found\n[exit 0]\n');
    const r = securityReport(dir);
    expect(r.doc).toMatchObject({ exists: true, status: 'done' });
    expect(r.doc.findings[0]).toMatchObject({ severity: 'high', status: 'open' });
    expect(r.bugs.map((b) => b.path)).toEqual(['docs/08-bugs/sync-security-1.md']);
    expect(r.secrets).toMatchObject({ ran: false, skipped: 'gitleaks not installed' });
    expect(r.deps).toMatchObject({ ran: true, skipped: null, vulns: [] });
    const none = securityReport(tmp());
    expect(none.doc.exists).toBe(false);
    expect(none.secrets.ran).toBe(false);
  });
});

describe('assets', () => {
  const png = (w: number, h: number) => {
    const b = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
    b.writeUInt32BE(13, 8);
    b.write('IHDR', 12, 'ascii');
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
  };

  it('classifies paths', () => {
    expect(assetKind('android/app/src/main/res/mipmap-hdpi/ic_launcher.png')).toBe('app-icon');
    expect(assetKind('ios/Runner/Assets.xcassets/AppIcon.appiconset/Icon-1024.png')).toBe('app-icon');
    expect(assetKind('assets/splash.png')).toBe('splash');
    expect(assetKind('fastlane/metadata/android/en-US/images/featureGraphic.png')).toBe('store');
    expect(assetKind('docs/06-design/exports/home.png')).toBe('design');
    expect(assetKind('assets/icons/flame.svg')).toBe('icon');
    expect(assetKind('assets/images/onboarding.webp')).toBe('image');
  });

  it('reads sizes from headers', () => {
    expect(imageSize(png(1024, 500), '.png')).toEqual({ width: 1024, height: 500 });
    expect(imageSize(Buffer.from('<svg viewBox="0 0 24 24"></svg>'), '.svg')).toEqual({ width: 24, height: 24 });
  });

  it('lists images and skips build output and dependencies', () => {
    const dir = tmp();
    for (const d of ['assets/icons', 'node_modules/x', 'build/app', 'docs/06-design', '.shipwright/worktrees/a'])
      mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, 'assets/icon.png'), png(1024, 1024));
    writeFileSync(join(dir, 'assets/icons/flame.svg'), '<svg width="24" height="24"/>');
    writeFileSync(join(dir, 'node_modules/x/logo.png'), png(1, 1));
    writeFileSync(join(dir, 'build/app/a.png'), png(1, 1));
    writeFileSync(join(dir, '.shipwright/worktrees/a/b.png'), png(1, 1));
    writeFileSync(join(dir, 'docs/06-design/app.pen'), '{}');
    const r = listAssets(dir);
    expect(r.assets.map((a) => [a.path, a.kind, a.width])).toEqual([
      ['assets/icon.png', 'app-icon', 1024],
      ['assets/icons/flame.svg', 'icon', 24],
    ]);
    expect(r.assets[0]?.thumb).toMatch(/^data:image\/png;base64,/);
    expect(r.designFile).toBe('docs/06-design/app.pen');
    expect(listAssets(dir, 1).truncated).toBe(true);
  });
});

describe('device lab', () => {
  it('parses the device QA table', () => {
    const rows = parseDeviceRun(`---
status: done
---
| AC id | Steps | Result | Evidence |
|---|---|---|---|
| AC-scanner-01 | Scan a known code | pass | shots/1.png |
| AC-scanner-02 | Deny camera | **fail** | shots/2.png |
| AC-sync-01 | Offline | blocked | — |
`);
    expect(rows.map((r) => [r.ac, r.result])).toEqual([
      ['AC-scanner-01', 'pass'],
      ['AC-scanner-02', 'fail'],
      ['AC-sync-01', 'blocked'],
    ]);
  });
});
