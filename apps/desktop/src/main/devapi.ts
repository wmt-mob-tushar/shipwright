/**
 * Routers for the session doctor (`doctor.*`) and the temporary Developer view (`dev.*`): the repo's docs/ (read-only,
 * path-guarded), Shipwright's own architecture map, a debugger (errors by class, launch commands, settings) and
 * read-only Instruct sessions about a part of the code. Merged into ./api. Reads the repo and the store; writes only
 * a setting you confirm in the UI and the Instruct session's own folder under SHIPWRIGHT_HOME.
 */

import { execFile } from 'node:child_process';
import { on } from 'node:events';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findBin } from '@shipwright/machine';
import { TRPCError } from '@trpc/server';
import { app as electronApp, shell } from 'electron';
import { z } from 'zod';
import { type Architecture, findRepoRoot, readRepoFile, scanArchitecture } from './devarch';
import { docPath, docsIndex, needlesOf, readDoc, searchDocs, sectionsMentioning } from './devdocs';
import { classify, type DoctorEvent } from './doctor';
import { type Engine, SHIPWRIGHT_HOME } from './engine';
import { safeOpenPath } from './safeopen';
import { t } from './trpc';

const SECRETISH = /token|secret|password|passwd|api[_-]?key|credential|bearer|cookie/i;

/** Masks secret values in a shell command or env listing (KEY=value → KEY=••••). */
export function maskSecrets(text: string): string {
  return text
    .replace(/\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|KEY|AUTH)[A-Z0-9_]*)=(?!\$\(keychain)(\S+)/g, '$1=••••')
    .replace(/(Bearer\s+)[\w.-]+/gi, '$1••••')
    .replace(/\b(sk-[\w-]{6})[\w-]+/g, '$1••••');
}

const maskValue = (key: string, value: unknown): unknown => {
  if (SECRETISH.test(key) && typeof value === 'string' && value) return '••••';
  if (value && typeof value === 'object')
    return JSON.parse(
      JSON.stringify(value, (k, v) => (k && SECRETISH.test(k) && typeof v === 'string' && v ? '••••' : v)),
    );
  return value;
};

export function devRouters(engine: Engine) {
  const { store, sessions } = engine;

  // ---- architecture: live scan of the repo, else the JSON the build wrote ----
  let arch: { at: number; value: Architecture } | null = null;
  const repoRoot = (): string | null => {
    const starts = [process.env.SHIPWRIGHT_REPO, safeAppPath(), process.cwd(), import.meta.dirname].filter(
      Boolean,
    ) as string[];
    for (const s of starts) {
      const r = findRepoRoot(s);
      if (r) return r;
    }
    return null;
  };
  const architecture = (fresh = false): Architecture => {
    if (!fresh && arch && Date.now() - arch.at < 60_000) return arch.value;
    const root = repoRoot();
    let value: Architecture;
    if (root) value = scanArchitecture(root);
    else {
      const built = join(import.meta.dirname, 'architecture.json');
      if (!existsSync(built))
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Shipwright source not found and no architecture.json' });
      value = { ...(JSON.parse(readFileSync(built, 'utf8')) as Architecture), source: 'build', root: null };
    }
    arch = { at: Date.now(), value };
    return value;
  };

  // ---- CLI detection (path + --version), cached ----
  const versions = new Map<string, { at: number; path: string | null; version: string | null }>();
  const detect = async (name: string) => {
    const c = versions.get(name);
    if (c && Date.now() - c.at < 300_000) return c;
    const path = findBin(name) ?? null;
    const version = path
      ? await new Promise<string | null>((done) =>
          execFile(path, ['--version'], { timeout: 4000 }, (err, out) =>
            done(err ? null : String(out).trim().split('\n')[0]?.slice(0, 80) || null),
          ),
        )
      : null;
    const v = { at: Date.now(), path, version };
    versions.set(name, v);
    return v;
  };

  const sessionOf = (id: string) => {
    const s = store.session(id);
    if (!s) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown session' });
    return s;
  };

  return {
    // ---------- session doctor ----------
    doctor: t.router({
      /** What the doctor did, newest first. */
      events: t.procedure
        .input(z.object({ limit: z.number().default(200) }).default({ limit: 200 }))
        .query(({ input }) => engine.doctor?.events(input.limit) ?? []),
      enabled: t.procedure.query(() => store.getSetting<boolean>('doctor.enabled', true) !== false),
      setEnabled: t.procedure
        .input(z.object({ on: z.boolean() }))
        .mutation(({ input }) => store.setSetting('doctor.enabled', input.on)),
      /** Each doctor action as it happens. */
      onEvent: t.procedure.subscription(async function* (opts) {
        if (!engine.doctor) return;
        for await (const [ev] of on(engine.doctor, 'event', { signal: opts.signal })) yield ev as DoctorEvent;
      }),
    }),

    // ---------- Developer view (temporary) ----------
    dev: t.router({
      architecture: t.procedure
        .input(z.object({ fresh: z.boolean().default(false) }).default({ fresh: false }))
        .query(({ input }) => architecture(input.fresh)),
      /** Live numbers for one node: sessions, errors, tool calls, settings keys, CLI detection. */
      nodeStats: t.procedure.input(z.object({ id: z.string() })).query(async ({ input }) => {
        const node = architecture().nodes.find((n) => n.id === input.id);
        if (!node) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown node' });
        const settings = node.settings.flatMap((k) =>
          store.settingsList(k, 50).map((s) => ({ key: s.key, value: maskValue(s.key, s.value) })),
        );
        const out: {
          settings: { key: string; value: unknown }[];
          sessions: number | null;
          failed: number | null;
          toolCalls: number | null;
          errors: number | null;
          doctorEvents: number | null;
          detected: { path: string | null; version: string | null } | null;
        } = {
          settings: settings.slice(0, 80),
          sessions: null,
          failed: null,
          toolCalls: null,
          errors: null,
          doctorEvents: null,
          detected: null,
        };
        const name = node.label;
        if (node.kind === 'cli') {
          const d = await detect(name);
          out.detected = { path: d.path, version: d.version };
          if (name === 'claude' || name === 'codex') {
            const all = store.sessions({ limit: 5000 }).filter((s) => s.cli === name);
            out.sessions = all.length;
            out.failed = all.filter((s) => s.state === 'failed').length;
          }
          out.errors = store.linesWhere({ kinds: ['error', 'stderr'], contains: name, limit: 5000 }).length;
        }
        if (node.kind === 'mcp') {
          const calls = [
            ...store.linesWhere({ kinds: ['tool'], contains: `mcp__${name}__`, limit: 5000 }),
            ...store.linesWhere({ kinds: ['tool'], contains: `${name}:`, limit: 5000 }),
          ];
          out.toolCalls = calls.length;
          out.sessions = new Set(calls.map((c) => c.sessionId)).size;
          out.errors = store.linesWhere({
            kinds: ['error'],
            contains: name === 'pencil' ? 'Pencil' : name,
            limit: 5000,
          }).length;
        }
        if (node.id === 'module:doctor') out.doctorEvents = engine.doctor?.events(5000).length ?? 0;
        if (node.id === 'module:pencilguard')
          out.doctorEvents = store.needs(true).filter((n) => /Pencil|app\.pen/.test(n.title)).length;
        return out;
      }),
      /** A repo file for the read-only code viewer. */
      file: t.procedure.input(z.object({ path: z.string() })).query(({ input }) => {
        const root = repoRoot();
        if (!root) throw new TRPCError({ code: 'NOT_FOUND', message: 'Shipwright source not found' });
        try {
          return readRepoFile(root, input.path);
        } catch (e) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
        }
      }),
      /** Docs tab: every markdown file under the repo's docs/ folder, grouped (architecture first) with headings. */
      docs: t.procedure.query(() => {
        const root = repoRoot();
        if (!root) throw new TRPCError({ code: 'NOT_FOUND', message: 'Shipwright source not found' });
        return docsIndex(root);
      }),
      /** One doc for the reader; only *.md under docs/ (path-guarded). */
      doc: t.procedure.input(z.object({ path: z.string() })).query(({ input }) => {
        const root = repoRoot();
        if (!root) throw new TRPCError({ code: 'NOT_FOUND', message: 'Shipwright source not found' });
        try {
          const { abs: _abs, ...doc } = readDoc(root, input.path);
          return doc;
        } catch (e) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
        }
      }),
      /** Full-text search over the docs: matching sections with a snippet. */
      docSearch: t.procedure.input(z.object({ q: z.string().max(200) })).query(({ input }) => {
        const root = repoRoot();
        return root ? searchDocs(root, input.q) : [];
      }),
      /** "Read about this": the doc sections that mention a map node's files or name, best first. */
      docLinks: t.procedure.input(z.object({ nodeId: z.string() })).query(({ input }) => {
        const root = repoRoot();
        const node = architecture().nodes.find((n) => n.id === input.nodeId);
        if (!root || !node) return [];
        return sectionsMentioning(root, needlesOf(node));
      }),
      /** Opens a doc in the system editor (same guard as `doc`). */
      openDoc: t.procedure.input(z.object({ path: z.string() })).mutation(async ({ input }) => {
        const root = repoRoot();
        if (!root) throw new TRPCError({ code: 'NOT_FOUND', message: 'Shipwright source not found' });
        let abs: string;
        try {
          abs = docPath(root, input.path);
        } catch (e) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
        }
        const err = await safeOpenPath(abs, (p) => shell.openPath(p));
        if (err) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: err });
        return true;
      }),
      /** Errors across every app, grouped by the doctor's classes (plus "other"), newest first. */
      errors: t.procedure
        .input(z.object({ limit: z.number().default(3000) }).default({ limit: 3000 }))
        .query(({ input }) => {
          const lines = store.linesWhere({ kinds: ['error', 'stderr'], limit: input.limit });
          const rows = new Map<string, { appId: string | null; role: string; task: string } | null>();
          const groups = new Map<
            string,
            { cls: string; count: number; sessions: Set<string>; samples: Record<string, unknown>[] }
          >();
          for (const l of lines) {
            const cls = classify(l.kind, l.text)?.cls ?? 'other';
            if (!rows.has(l.sessionId)) {
              const s = store.session(l.sessionId);
              rows.set(l.sessionId, s ? { appId: s.appId, role: s.role, task: s.task } : null);
            }
            const g = groups.get(cls) ?? { cls, count: 0, sessions: new Set<string>(), samples: [] };
            g.count++;
            g.sessions.add(l.sessionId);
            if (g.samples.length < 25) g.samples.push({ ...l, ...(rows.get(l.sessionId) ?? {}) });
            groups.set(cls, g);
          }
          return [...groups.values()]
            .map((g) => ({ cls: g.cls, count: g.count, sessions: g.sessions.size, samples: g.samples }))
            .sort((a, b) => b.count - a.count);
        }),
      /** The exact launch of a session: command, env, the stored spec, overrides and doctor allow rules (secrets masked). */
      launch: t.procedure.input(z.object({ id: z.string() })).query(({ input }) => {
        const s = sessionOf(input.id);
        const account = store.account(s.accountId);
        const spec = store.getSetting<Record<string, unknown> | null>(`session.${s.id}.launch`, null);
        const env = [...s.command.matchAll(/(?:^|\s)([A-Z][A-Z0-9_]*)=(\S+)/g)].map((m) => ({
          key: m[1] as string,
          value: maskSecrets(`${m[1]}=${m[2]}`).split('=').slice(1).join('='),
        }));
        const cut = (v: unknown, n: number) => (typeof v === 'string' && v.length > n ? `${v.slice(0, n)}…` : v);
        return {
          session: s,
          account: account
            ? { id: account.id, label: account.label, kind: account.kind, configDir: account.configDir }
            : null,
          command: maskSecrets(s.command),
          env,
          spec: spec
            ? (maskValue('launch', {
                ...spec,
                systemPrompt: cut(spec.systemPrompt, 6000),
                prompt: cut(spec.prompt, 6000),
              }) as Record<string, unknown>)
            : null,
          overrides: store.getSetting(`session.${s.id}.overrides`, null),
          allow: store.getSetting<string[]>(`session.${s.id}.allow`, []),
          doctorWait: store.getSetting<string | null>(`doctor.wait.${s.id}`, null),
        };
      }),
      /** Settings by key prefix (secret-looking values masked). */
      settings: t.procedure
        .input(z.object({ prefix: z.string().default('') }).default({ prefix: '' }))
        .query(({ input }) =>
          store.settingsList(input.prefix, 3000).map((s) => ({ key: s.key, value: maskValue(s.key, s.value) })),
        ),
      /** Writes one setting (the UI asks for confirmation first). `value` is JSON. */
      setSetting: t.procedure.input(z.object({ key: z.string().min(1), json: z.string() })).mutation(({ input }) => {
        let value: unknown;
        try {
          value = JSON.parse(input.json);
        } catch {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'The value must be valid JSON' });
        }
        store.setSetting(input.key, value);
        return { key: input.key, value };
      }),
      /** Pencil guard state for an app, re-checked now. */
      pencilCheck: t.procedure.input(z.object({ appId: z.string() })).mutation(async ({ input }) => {
        const a = store.apps().find((x) => x.id === input.appId);
        if (!a || !engine.pencilGuard) throw new TRPCError({ code: 'NOT_FOUND', message: 'No app or no guard' });
        return engine.pencilGuard.probe(a.id, a.path);
      }),
      /**
       * Instruct: a read-only Claude session (permission mode `plan`, only Read/Glob/Grep) about the selected node,
       * with its files as context. It runs in its own folder under SHIPWRIGHT_HOME so nothing lands in the repo.
       */
      instruct: t.procedure
        .input(z.object({ nodeId: z.string(), instruction: z.string().min(3).max(4000) }))
        .mutation(({ input }) => {
          const a = architecture();
          const node = a.nodes.find((n) => n.id === input.nodeId);
          if (!node) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown node' });
          const root = a.root ?? repoRoot();
          if (!root) throw new TRPCError({ code: 'NOT_FOUND', message: 'Shipwright source not found' });
          const cwd = join(SHIPWRIGHT_HOME, 'dev-instruct');
          mkdirSync(cwd, { recursive: true });
          const near = a.edges
            .filter((e) => e.from === node.id || e.to === node.id)
            .map((e) => `${e.from} -${e.kind}-> ${e.to}`)
            .slice(0, 30);
          const files = [...node.files, ...node.tests].slice(0, 20).map((f) => join(root, f));
          const prompt = `You answer questions about Shipwright's own source code. This is read-only: do not edit, write or run anything; read files with Read, Glob and Grep only.

Repository root: ${root}
Selected part: ${node.label} (${node.kind}${node.path ? `, ${node.path}` : ''})
Its purpose (header comment): ${node.doc || '(none)'}
Its files (absolute paths; read what you need):
${files.map((f) => `- ${f}`).join('\n') || '- (none: search the repository)'}
Its edges: ${near.join('; ') || '(none)'}

Instruction from the developer:
${input.instruction}

Answer concisely in Markdown, citing file:line for every claim.`;
          try {
            const { session } = sessions.start({
              appId: null,
              role: 'architect',
              task: `Developer view · ${node.label}`,
              cwd,
              prompt,
              modelId: store.getSetting<string>('dev.instruct.model', 'haiku'),
              effort: 'low',
              overrides: { permissionMode: 'plan', allowedTools: ['Read', 'Glob', 'Grep'] },
            });
            return { sessionId: session.id };
          } catch (e) {
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: (e as Error).message });
          }
        }),
    }),
  };
}

function safeAppPath(): string | null {
  try {
    return electronApp?.getAppPath?.() ?? null;
  } catch {
    return null;
  }
}
