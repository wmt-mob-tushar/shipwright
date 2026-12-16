import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { asksUser, classify, createDoctor, programOf, REPEAT_LIMIT, safeCommand } from './doctor';

// Real messages from LeafDoc's sessions (table session_lines).
const REAL = {
  approval: 'This command requires approval',
  bashDenied:
    'Permission to use Bash has been denied. IMPORTANT: You *may* attempt to accomplish this action using other tools',
  pencil:
    'MCP error -32603: failed to connect to running Pencil app: desktop after 3 attempts: transport not connected',
  noConversation: 'No conversation found with session ID: 0b8a7f7e-0f35-4a4b-9b55-0c3cfb0b1d11',
  codex:
    'WARNING: This thread is configured to ask a human for approval. `codex exec` runs non-interactively and immediately rejects approval requests it receives.',
  limit: "You've hit your usage limit. Upgrade to Pro or try again at 5:12 PM.",
  noFile: 'File does not exist. Note: your current working directory is /tmp/leafdoc.',
  firecrawl: "Claude requested permissions to use mcp__firecrawl__firecrawl_scrape, but you haven't granted it yet.",
  notFound: '/bin/sh: 1: flutterfire: not found',
};

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-'));
  const store = new Store(join(dir, 'db.sqlite'));
  const cwd = join(dir, 'leafdoc');
  mkdirSync(join(cwd, 'docs', '02-spec'), { recursive: true });
  writeFileSync(join(cwd, 'docs', '02-spec', 'modules.json'), '[]');
  const row: SessionRow = {
    id: newId('ses_'),
    appId: 'app_leaf',
    role: 'designer',
    task: 'P4 Design system',
    cli: 'claude',
    accountId: 'acc',
    model: 'sonnet',
    effort: 'medium',
    cwd,
    pid: null,
    state: 'running',
    parentId: null,
    lineage: 'new',
    cliSessionId: null,
    turns: 1,
    freshTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    startedAt: new Date().toISOString(),
    lastEventAt: new Date().toISOString(),
    transcriptPath: null,
    summary: null,
    command: '',
  };
  store.insertSession(row);
  const sent: { id: string; text: string; interrupt?: boolean }[] = [];
  const paused: string[] = [];
  const fake = Object.assign(new EventEmitter(), {
    send: (id: string, text: string, o?: { interrupt?: boolean }) => sent.push({ id, text, interrupt: o?.interrupt }),
    pause: (id: string) => paused.push(id),
    isLive: () => true,
  });
  const bins: Record<string, string> = { flutter: '/opt/flutter/bin/flutter', python3: '/usr/bin/python3' };
  const doctor = createDoctor({ store, sessions: fake, resolveBin: (n) => bins[n] ?? null });
  const line = (kind: string, text: string) => {
    store.addLine(row.id, kind, text);
    fake.emit('line', { sessionId: row.id, kind, text });
  };
  return { store, row, cwd, sent, paused, doctor, line, fake };
};

describe('classify (real messages)', () => {
  it('sorts each real error into its class', () => {
    expect(classify('error', REAL.approval)?.cls).toBe('permission');
    expect(classify('error', REAL.bashDenied)).toEqual({ cls: 'permission', subject: 'Bash' });
    expect(classify('error', REAL.firecrawl)).toEqual({
      cls: 'permission',
      subject: 'mcp__firecrawl__firecrawl_scrape',
    });
    expect(classify('error', REAL.pencil)?.cls).toBe('pencil');
    expect(classify('stderr', REAL.codex)?.cls).toBe('codex-approval');
    expect(classify('error', REAL.noFile)).toEqual({ cls: 'path', subject: '/tmp/leafdoc' });
    expect(classify('error', REAL.notFound)).toEqual({ cls: 'command', subject: 'flutterfire' });
    expect(classify('error', 'zsh: command not found: jq')).toEqual({ cls: 'command', subject: 'jq' });
    // Recovery owns these: the doctor must not double-handle.
    expect(classify('error', REAL.limit)?.cls).toBe('handled');
    expect(classify('error', REAL.noConversation)?.cls).toBe('handled');
    expect(classify('error', 'API Error: 401 unauthorized')?.cls).toBe('handled');
    expect(classify('text', REAL.approval)).toBeNull();
  });
  it('spots a final message that asks the user', () => {
    expect(asksUser('To unblock: open Pencil and create docs/06-design/app.pen, then re-run me.')).toBe(true);
    expect(asksUser('I need you to approve the Bash command so I can run flutter create.')).toBe(true);
    expect(asksUser('Should I use Riverpod or BLoC?')).toBe(true);
    expect(asksUser('Done. Wrote docs/02-spec/modules.json with 6 modules.')).toBe(false);
    // A restated plan with a "### Blocked" heading is not a question (real Scout output, 2026-12-10).
    expect(
      asksUser('## Work State\n### Completed\n- (none)\n### Blocked\n- (none)\n## Next Move\n1. Collect summaries.'),
    ).toBe(false);
    expect(asksUser('Status: BLOCKED until the design file exists.')).toBe(true);
  });
  it('reads the program and judges safety against the session folder', () => {
    expect(programOf('cd /w/app && flutter pub get')).toBe('flutter');
    expect(programOf('FOO=1 rtk flutter test')).toBe('flutter');
    expect(safeCommand('flutter pub get', '/w/app')).toBe(true);
    expect(safeCommand('cat /w/app/lib/main.dart', '/w/app')).toBe(true);
    expect(safeCommand('cat /etc/passwd', '/w/app')).toBe(false);
    expect(safeCommand('rm -rf build', '/w/app')).toBe(false);
    expect(safeCommand('ls ~/.ssh', '/w/app')).toBe(false);
  });
});

describe('createDoctor', () => {
  it('allows a safe denied command for this session only and tells the agent', () => {
    const { store, row, sent, line } = setup();
    line('tool', 'Bash flutter create --org com.leafdoc .');
    line('error', REAL.approval);
    expect(store.getSetting(`session.${row.id}.allow`, [])).toEqual(['Bash(flutter:*)']);
    expect(sent[0]?.text).toMatch(/flutter.*allowed/);
    expect(sent[0]?.interrupt).toBe(true);
    const sys = store.lines(row.id).filter((l) => l.kind === 'system');
    expect(sys.at(-1)?.text).toMatch(/^doctor: allowed Bash\(flutter:\*\)/);
  });
  it('leaves an unsafe command denied and says why', () => {
    const { store, row, sent, line } = setup();
    line('tool', 'Bash sudo apt install jq');
    line('error', REAL.bashDenied);
    expect(store.getSetting(`session.${row.id}.allow`, [])).toEqual([]);
    expect(sent[0]?.text).toMatch(/needs a human's approval/);
  });
  it('steers a firecrawl MCP request to WebFetch', () => {
    const { store, row, sent, line } = setup();
    line('tool', 'mcp__firecrawl__firecrawl_scrape https://x.dev');
    line('error', REAL.firecrawl);
    expect(store.getSetting(`session.${row.id}.allow`, [])).toEqual(['WebFetch', 'WebSearch']);
    expect(sent[0]?.text).toMatch(/WebFetch/);
  });
  it('sends the corrected absolute path for a missing file', () => {
    const { cwd, sent, line, row } = setup();
    line('tool', 'Read docs/modules.json');
    line('error', REAL.noFile.replace('/tmp/leafdoc', cwd));
    expect(sent[0]?.text).toContain(join(cwd, 'docs', '02-spec', 'modules.json'));
    expect(sent[0]?.id).toBe(row.id);
  });
  it('fixes PATH for an installed command, asks you to install a missing one', () => {
    const { store, sent, line } = setup();
    line('tool', 'Bash flutter --version');
    line('error', 'bash: flutter: command not found');
    expect(sent[0]?.text).toContain('/opt/flutter/bin/flutter');
    line('tool', 'Bash flutterfire configure');
    line('error', REAL.notFound);
    const need = store.needs().find((n) => n.title === 'Install flutterfire');
    expect(need?.type).toBe('HUMAN_ONLY');
    expect(store.notifications(5)[0]?.text).toMatch(/Install flutterfire/);
  });
  it('points a missing python at python3 instead of asking you to install it', () => {
    const { store, sent, line } = setup();
    line('tool', 'Bash python scripts/check.py');
    line('error', 'zsh: command not found: python');
    expect(sent[0]?.text).toMatch(/Use `python3` instead of `python`/);
    expect(store.needs().some((n) => n.title === 'Install python')).toBe(false);
  });
  it('opens Needs-you for Pencil and ignores limits and lost transcripts', () => {
    const { store, row, line, sent } = setup();
    line('error', REAL.limit);
    line('error', REAL.noConversation);
    expect(sent).toHaveLength(0);
    line('tool', 'mcp__pencil__get_app_state {}');
    line('error', REAL.pencil);
    expect(store.needs()[0]?.title).toBe('Open Pencil');
    expect(store.getSetting(`doctor.wait.${row.id}`, null)).toBe(store.needs()[0]?.id);
  });
  it('pauses after the same error three times', () => {
    const { store, row, paused, line } = setup();
    for (let i = 0; i < REPEAT_LIMIT; i++) {
      line('tool', `Bash ls /w/${i}`);
      line('error', `ls: cannot access '/w/${i}': ${REAL.approval}`);
    }
    expect(paused).toEqual([row.id]);
    expect(store.needs().some((n) => /Same error/.test(n.title))).toBe(true);
  });
  it('turns a run that ends asking you into Needs-you, and sends your answer back', async () => {
    const { store, row, line, fake, sent, doctor } = setup();
    fake.emit('line', { sessionId: row.id, kind: 'system', text: 'Started on Claude · sonnet' });
    line('tool', 'mcp__pencil__get_app_state {}');
    line('text', 'To unblock: open Pencil, create docs/06-design/app.pen and keep it active. Then re-run me.');
    store.updateSession(row.id, { state: 'ended' });
    fake.emit('change', store.session(row.id));
    const need = store.needs()[0];
    expect(need?.type).toBe('DECISION');
    expect(store.getSetting(`doctor.wait.${row.id}`, null)).toBe(need?.id);
    store.resolveNeed(need!.id, 'It is open now');
    await new Promise((r) => setTimeout(r, 5));
    expect(store.getSetting(`doctor.wait.${row.id}`, null)).toBeNull();
    expect(sent.at(-1)?.text).toMatch(/It is open now/);
    expect(doctor.events().map((e) => e.action)).toEqual(['answered', 'needs-you']);
  });
  it('leaves a non-interactive run that ends asking (the radar Scout) to its own retry', () => {
    const { store, row, line, fake } = setup();
    store.setSetting(`session.${row.id}.nonInteractive`, true);
    fake.emit('line', { sessionId: row.id, kind: 'system', text: 'Started on Claude · sonnet' });
    line(
      'text',
      '## Objective\nFind app ideas.\n## Work State\nNothing yet.\n## Next Move\nShould I start with Reddit?',
    );
    store.updateSession(row.id, { state: 'ended' });
    fake.emit('change', store.session(row.id));
    expect(store.needs()).toHaveLength(0);
  });
  it('leaves Ask Rivet chat replies alone (they always end waiting for you)', () => {
    const { store, row, line, fake } = setup();
    store.updateSession(row.id, { role: 'rivet' } as never);
    fake.emit('line', { sessionId: row.id, kind: 'system', text: 'Started on Codex · gpt' });
    line('text', 'Hello! What app would you like to build?');
    store.updateSession(row.id, { state: 'ended' });
    fake.emit('change', store.session(row.id));
    expect(store.needs()).toHaveLength(0);
  });

  it('does nothing when the run wrote its files or the doctor is off', () => {
    const { store, row, line, fake } = setup();
    fake.emit('line', { sessionId: row.id, kind: 'system', text: 'Started on Claude · sonnet' });
    line('tool', 'Write /w/docs/a.md');
    line('text', 'Should I also write b.md?');
    store.updateSession(row.id, { state: 'ended' });
    fake.emit('change', store.session(row.id));
    expect(store.needs()).toHaveLength(0);
    store.setSetting('doctor.enabled', false);
    line('tool', 'Bash flutter test');
    line('error', REAL.approval);
    expect(store.getSetting(`session.${row.id}.allow`, [])).toEqual([]);
  });
});
