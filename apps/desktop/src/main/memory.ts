/**
 * Project memory for every app: the vault graph, context packs, prompt-cache stats, session rules and handoff
 * notes. Agents never share a chat; they remember through the app folder's files.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { model } from '@shipwright/router';
import { isLimitNotice } from '@shipwright/sessions';
import type { SessionRow } from '@shipwright/shared';
import type { Store } from '@shipwright/store';
import {
  buildPack,
  codegraphImports,
  focusFor,
  hasCodegraph,
  indexVault,
  sessionTouches,
  type VaultIndex,
} from '@shipwright/vault';
import type { Knowledge } from './knowledge';
import type { McpServer } from './tools';

export interface MemoryRules {
  /** Resume only while the prompt cache is warm; otherwise start fresh from the handoff note. */
  resumeWarmOnly: boolean;
  /** Hand a Claude session to a fresh one at this share of the context window (null = off). */
  compactPct: number | null;
  /** Context window the percentage applies to, in tokens. */
  contextWindow: number;
  /** Re-run a failed task as a fork (new branch of the transcript) instead of retrying in place. */
  forkNotRetry: boolean;
  /** Roles that write the one-hour prompt cache (ENABLE_PROMPT_CACHING_1H=1); the rest use 5 minutes. */
  longCacheRoles: string[];
  /** Before a parallel batch of the same role, warm the shared prefix with one tiny session first. */
  prewarmBatch: boolean;
  /** Keep stored session logs this many days (handoff notes are kept forever). null = forever. */
  transcriptDays: number | null;
  /** Index each app folder with CodeGraph and attach it to every session. */
  codegraph: boolean;
  /** Context pack budget, in tokens. */
  packBudget: number;
}

/** Task prefix of pre-warm sessions (memory.prewarm); they write no handoff note. */
export const PREWARM_TASK = 'Pre-warm the prompt cache';

export const DEFAULT_RULES: MemoryRules = {
  resumeWarmOnly: true,
  compactPct: 70,
  contextWindow: 400_000,
  forkNotRetry: true,
  longCacheRoles: ['reviewer'],
  prewarmBatch: true,
  transcriptDays: 30,
  codegraph: true,
  packBudget: 12000,
};

/**
 * The project's memory every role starts from, whatever its task: the research verdict, the feature backlog, the
 * PRD, the UX research, the architecture and the design system, each cut to its first sections. Without these a
 * session that switched model or login (or a module worktree) saw only its own task and lost the research.
 */
export function anchorsFor(role: string): { path: string; reason: string; maxChars: number }[] {
  const out: { path: string; reason: string; maxChars: number }[] = [];
  const add = (path: string, reason: string, maxChars: number) => out.push({ path, reason, maxChars });
  const research = ['analyst-a', 'analyst-b', 'reconcile'].includes(role);
  const builder = ['mobile-dev', 'web-dev', 'backend-dev', 'supabase', 'debugger', 'reviewer', 'qa-tests'].includes(
    role,
  );
  const designer = ['design-system', 'screens'].includes(role);
  if (!research) add('docs/02-research/verdict.md', 'product memory · research verdict', 3200);
  if (!research && role !== 'feature-scout')
    add('docs/03-features/backlog.md', 'product memory · scored features', 2400);
  if (!research && role !== 'pm') add('docs/03-prd.md', 'product memory · PRD scope', 4000);
  if (designer || builder || ['pm', 'architect', 'feature-scout', 'qa-device', 'qa-flow'].includes(role))
    add('docs/03-ux-research.md', 'product memory · UX research', 2400);
  if (builder || ['tech-lead', 'db-designer', 'security', 'qa-device'].includes(role))
    add('docs/04-architecture.md', 'product memory · architecture', 3200);
  if (designer || builder || role === 'qa-device') {
    add('docs/06-design/ui-research.md', 'product memory · UI direction', 1600);
    add('docs/06-design/design-system.md', 'product memory · design system', 3200);
  }
  return out;
}

const FIVE_MIN = 5 * 60_000;
const ONE_HOUR = 60 * 60_000;

export function createMemory(deps: {
  store: Store;
  home: string;
  resolveBin: (name: string) => string | null;
  /** Shared cross-app knowledge (blueprints, research, skills) offered in context packs. */
  knowledge?: Knowledge | null;
}) {
  const { store } = deps;
  const rules = (): MemoryRules => ({
    ...DEFAULT_RULES,
    ...store.getSetting<Partial<MemoryRules>>('memory.rules', {}),
  });
  const packBudget = () => {
    const b = rules().packBudget;
    // 8000 was the old default: too small once every pack carries the product memory.
    return b === 8000 ? DEFAULT_RULES.packBudget : b;
  };
  const cache = new Map<string, { at: number; index: VaultIndex }>();
  const indexing = new Set<string>();

  const appOf = (appId: string | null) => (appId ? store.apps().find((a) => a.id === appId) : undefined);

  const vault = (appId: string, fresh = false): VaultIndex | null => {
    const app = appOf(appId);
    if (!app || !existsSync(app.path)) return null;
    const hit = cache.get(appId);
    if (!fresh && hit && Date.now() - hit.at < 15_000) return hit.index;
    const index = indexVault(app.path, { codegraphImports });
    cache.set(appId, { at: Date.now(), index });
    return index;
  };

  /** Runs `codegraph init` (first time) or `codegraph sync` in the folder, in the background. */
  const dirty = new Set<string>();
  const codegraph = (path: string, mode: 'init' | 'sync') => {
    const bin = deps.resolveBin('codegraph');
    if (!rules().codegraph || !bin) return;
    if (indexing.has(path)) {
      dirty.add(path); // sync again when the running pass ends, so files written meanwhile get indexed
      return;
    }
    if (mode === 'init' && hasCodegraph(path)) return;
    if (mode === 'sync' && !hasCodegraph(path)) return;
    indexing.add(path);
    dirty.delete(path);
    const child = spawn(bin, mode === 'init' ? ['init', '-y', '--local-only', path] : ['sync', path], {
      cwd: path,
      stdio: 'ignore',
      env: process.env,
    });
    // A hung codegraph must not block indexing this folder until restart.
    const killer = setTimeout(() => child.kill('SIGKILL'), 10 * 60_000);
    const done = () => {
      clearTimeout(killer);
      indexing.delete(path);
      if (dirty.delete(path)) codegraph(path, 'sync');
    };
    child.on('exit', done);
    child.on('error', done);
  };

  /**
   * Cache TTL the stream reported for a Claude session: `1h` when its cache writes were one-hour writes, `5m` when
   * they were five-minute writes (subagents, or after usage credits are drawn). Unknown until the first write.
   */
  const observedTtl = new Map<string, number>();
  /**
   * How long a session's prompt cache stays warm. Claude Code `-p` on a subscription writes the one-hour cache by
   * default (within plan usage), so Claude defaults to 1 h unless the stream's 5m/1h split said otherwise.
   * Codex: 5 minutes.
   */
  const ttlMs = (s: Pick<SessionRow, 'role' | 'cli'> & { id?: string }) => {
    if (s.cli !== 'claude') return FIVE_MIN;
    const seen = s.id ? observedTtl.get(s.id) : undefined;
    if (seen) return seen;
    return ONE_HOUR;
  };
  const warmUntil = (s: SessionRow) => (s.cli === 'claude' ? Date.parse(s.lastEventAt) + ttlMs(s) : null);

  /** Shared items for a session (pointers + short summaries), counted as savings when injected. */
  const sharedSection = (
    input: { appId: string; role: string; task: string },
    appPath: string,
  ): { text: string; tokens: number; items: ReturnType<Knowledge['sharedFor']>['items'] } => {
    const none = { text: '', tokens: 0, items: [] };
    if (!deps.knowledge || store.getSetting<boolean>('cache.shared', true) === false) return none;
    if (input.task.startsWith(PREWARM_TASK)) return none;
    try {
      const r = deps.knowledge.sharedFor({
        role: input.role,
        task: input.task,
        appId: input.appId,
        appPath,
        researchTtlDays: store.getSetting<number>('cache.researchTtlDays', 30),
      });
      if (!r.items.length) return none;
      store.addCacheSaving({ appId: input.appId, kind: 'shared', hits: r.items.length });
      return { text: r.text, tokens: Math.ceil(r.text.length / 4), items: r.items };
    } catch {
      return none; // a broken shared folder never blocks a session
    }
  };

  const handoffDir = (cwd: string) => join(cwd, '.shipwright', 'handoffs');
  const handoffName = (s: SessionRow) => `${s.startedAt.slice(0, 10)}-${s.role}-${s.id.slice(-6)}.md`;

  return {
    rules,
    setRules(patch: Partial<MemoryRules>) {
      const next = { ...rules(), ...patch };
      store.setSetting('memory.rules', next);
      return next;
    },
    ttlMs,
    warmUntil,
    vault,
    ensureIndexed(appId: string) {
      const app = appOf(appId);
      if (app) codegraph(app.path, 'init');
    },
    indexing: (appId: string) => {
      const app = appOf(appId);
      return !!app && indexing.has(app.path);
    },

    /** Context handoff threshold in tokens (the 70% rule, else the team library's fixed setting). */
    handoffTokens(): number {
      const r = rules();
      return r.compactPct
        ? Math.round((r.compactPct / 100) * r.contextWindow)
        : store.getSetting<number>('sessions.contextHandoffTokens', 300_000);
    },

    /** Builds and records the context pack for a new session; returns the text for its prompt. */
    contextPack(input: {
      sessionId: string;
      appId: string | null;
      role: string;
      task: string;
      cwd: string;
    }): string | null {
      if (!input.appId) return null;
      const app = appOf(input.appId);
      if (!app) return null;
      const shared = sharedSection({ ...input, appId: input.appId }, app.path);
      // A module worktree is a checkout of the app on its own branch: it gets its own pack (its docs, its progress
      // and its handoff notes), so a session there continues with the same project memory as one in the app folder.
      const worktree = app.path !== input.cwd;
      if (!worktree) codegraph(app.path, 'init');
      const index = worktree
        ? existsSync(input.cwd)
          ? indexVault(input.cwd, { codegraphImports })
          : null
        : vault(input.appId, true);
      if (!index) return shared.text || null;
      const extra: { path: string; reason: string }[] = [];
      if (index.notes.some((n) => n.id === '.shipwright/progress.md'))
        extra.push({ path: '.shipwright/progress.md', reason: 'progress checkpoint' });
      const lastHandoff = index.notes
        .filter((n) => n.group === 'sessions' && n.id.includes(`-${input.role}-`))
        .sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
      if (lastHandoff) extra.push({ path: lastHandoff.id, reason: 'last handoff note for this role' });
      const have = new Set(index.notes.map((n) => n.id));
      extra.push(...anchorsFor(input.role).filter((a) => have.has(a.path)));
      const pack = buildPack(index, {
        title: input.task.slice(0, 60),
        focus: focusFor(index, input.task),
        extra,
        // Shared knowledge comes out of the same budget, so the pack stays under it.
        budget: Math.max(1000, packBudget() - shared.tokens),
      });
      store.savePack({
        sessionId: input.sessionId,
        appId: input.appId,
        at: new Date().toISOString(),
        title: pack.title,
        tokens: pack.tokens + shared.tokens,
        budget: packBudget(),
        items: [
          ...pack.items,
          ...shared.items.map((i) => ({
            path: i.path,
            group: 'shared',
            reason: `shared ${i.type} · ${i.title}`,
            tokens: Math.ceil((i.title.length + i.summary.length + i.path.length) / 4),
          })),
        ],
        leftOut: pack.leftOut.slice(0, 30),
      });
      const cg =
        hasCodegraph(app.path) || hasCodegraph(input.cwd)
          ? '\n\n## Code search\nThis folder is indexed by CodeGraph. Before grep or reading files, call the codegraph_explore MCP tool (or run `codegraph explore "<symbols or question>"`) to get the source of the symbols you need plus their callers.'
          : '';
      return [pack.items.length ? pack.text : '', shared.text, cg.trim()].filter(Boolean).join('\n\n') || null;
    },

    /** Env for a launch (the prompt-cache TTL for a role). MCP servers come from ./tools (per role). */
    launchExtras(s: SessionRow): { env?: Record<string, string> } {
      // Ask for the one-hour cache explicitly for long-cache roles (API-key logins default to 5 minutes).
      return s.cli === 'claude'
        ? { env: rules().longCacheRoles.includes(s.role) ? { ENABLE_PROMPT_CACHING_1H: '1' } : {} }
        : {};
    },

    /**
     * CodeGraph's MCP server for a session folder, when it or a folder above it is indexed (module worktrees
     * live under the app folder, so they use the app's index).
     */
    codegraphServer(cwd: string): McpServer | null {
      const bin = deps.resolveBin('codegraph');
      if (!rules().codegraph || !bin) return null;
      const app = cwd.split(`${sep}.shipwright${sep}worktrees${sep}`)[0] ?? cwd;
      if (hasCodegraph(cwd) || hasCodegraph(app)) return { name: 'codegraph', command: bin, args: ['serve', '--mcp'] };
      return null;
    },

    resumeWarm(s: SessionRow): boolean {
      if (!rules().resumeWarmOnly || s.cli !== 'claude') return true;
      return Date.now() < (warmUntil(s) ?? 0);
    },

    onUsage(
      s: SessionRow,
      u: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        cacheWrite1h: number;
        splitKnown?: boolean;
        costUsd: number;
      },
    ) {
      // Warmth follows what the CLI actually wrote: any one-hour write → 1 h; only five-minute writes → 5 min.
      if (s.cli === 'claude' && u.cacheWrite > 0 && u.splitKnown !== false)
        observedTtl.set(s.id, u.cacheWrite1h > 0 ? ONE_HOUR : FIVE_MIN);
      let saved = 0;
      try {
        const p = model(s.model).price;
        // Net of the write premium: 5-minute writes cost 0.25x input extra, 1-hour writes 1x extra. When the split
        // is unknown (cacheWrite1h 0 with writes), treat all writes as 1-hour, like costUsd does.
        const w1h = u.cacheWrite1h > 0 || u.cacheWrite === 0 ? u.cacheWrite1h : u.cacheWrite;
        const w5m = Math.max(0, u.cacheWrite - w1h);
        saved = (u.cacheRead * (p.input - p.cacheRead) - w5m * p.input * 0.25 - w1h * p.input) / 1_000_000;
      } catch {
        saved = 0;
      }
      store.addUsageHourly({ appId: s.appId, role: s.role, model: s.model, ...u, savedUsd: saved });
    },

    /** Writes the session's handoff note back to the vault and refreshes the code index. */
    onSettled(s: SessionRow) {
      const lastWords = (id: string) =>
        store
          .lines(id, 0, 5000)
          .filter((l) => l.kind === 'text' && !isLimitNotice(l.text))
          .slice(-3)
          .map((l) => l.text.trim())
          .join('\n\n')
          .slice(-2000);
      // No notes for sessions outside an app, nor for pre-warm pings (they would become the role's "last handoff").
      if (!s.appId || !existsSync(s.cwd) || s.task.startsWith(PREWARM_TASK)) return;
      const lines = store.toolLines([s.id]);
      const index = s.appId ? vault(s.appId, true) : null;
      const known = new Set(index?.notes.map((n) => n.id) ?? []);
      const touches = index ? sessionTouches(lines, s.cwd, known) : [];
      const read = touches.filter((t) => t.kind === 'read').map((t) => `[[${t.path}]]`);
      const wrote = touches.filter((t) => t.kind === 'wrote').map((t) => `[[${t.path}]]`);
      let progress = '';
      try {
        progress = readFileSync(join(s.cwd, '.shipwright', 'progress.md'), 'utf8').slice(0, 3000);
      } catch {
        progress = '';
      }
      const note = [
        '---',
        `session: ${s.id}`,
        `role: ${s.role}`,
        `model: ${s.model}`,
        `state: ${s.state}`,
        `started: ${s.startedAt}`,
        `fresh_tokens: ${s.freshTokens}`,
        `cache_read_tokens: ${s.cacheReadTokens}`,
        '---',
        `# Handoff · ${s.role} · ${s.task.slice(0, 80)}`,
        '',
        s.summary && !isLimitNotice(s.summary)
          ? `## Summary\n${s.summary.slice(0, 1500)}`
          : lastWords(s.id)
            ? `## Where it got to (it stopped before a summary; its last messages)\n${lastWords(s.id)}`
            : '## Summary\n(The session ended without a summary.)',
        read.length ? `## Read\n${read.slice(0, 40).join(' · ')}` : '',
        wrote.length ? `## Wrote\n${wrote.slice(0, 40).join(' · ')}` : '',
        progress ? `## Progress at the end\n${progress}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      mkdirSync(handoffDir(s.cwd), { recursive: true });
      writeFileSync(join(handoffDir(s.cwd), handoffName(s)), `${note}\n`);
      if (wrote.length) codegraph(s.cwd, 'sync');
    },

    /** Deletes stored logs past the retention rule. Handoff notes stay. */
    prune(): number {
      const days = rules().transcriptDays;
      if (!days) return 0;
      return store.pruneLines(new Date(Date.now() - days * 86_400_000).toISOString());
    },
  };
}

export type Memory = ReturnType<typeof createMemory>;
