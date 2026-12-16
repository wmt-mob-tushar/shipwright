/**
 * Pencil guard: a step holding the `pencil` resource starts only when the Pencil app's active document is the
 * app's own `docs/06-design/app.pen`. Pencil's MCP tools act only on the active document (`filePath` is ignored)
 * and Pencil can't open or create files from the CLI, so a designer started on the wrong document draws into it.
 * The guard spawns the Pencil MCP server (command/args from settings `tools.pencil.*`) as an MCP stdio client,
 * calls get_app_state and reads "Currently active canvas editor: `<path>`". When it is not the app's file it opens a
 * Needs-you item with the exact steps, notifies (link /apps/<id>/design), re-checks every 30 s and calls onReady
 * when it matches, so the pipeline starts the step by itself. It never reads or writes any .pen file.
 * Off with setting `pencil.guard` = false. See docs/build/11-orchestrator.md.
 */
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Store } from '@shipwright/store';

export interface McpCommand {
  command: string;
  args: string[];
}

/** The active editor's path from get_app_state's text, or null when no document is open. */
export function activeCanvas(text: string): string | null {
  const m = /Currently active canvas editor:\s*`([^`]+)`/.exec(text);
  return m?.[1]?.trim() || null;
}

/** Top-level nodes Pencil lists for the active document ("`id` (frame): Name"). */
export function topLevelNodes(text: string): { id: string; type: string; name: string }[] {
  const line = /Top-level nodes:\s*(.+)/.exec(text)?.[1] ?? '';
  return [...line.matchAll(/`([^`]+)`\s*\(([^)]+)\):\s*([^,[]+?)(?:\s*\[[^\]]*\])?(?:,|$)/g)].map((m) => ({
    id: m[1] ?? '',
    type: m[2] ?? '',
    name: (m[3] ?? '').trim(),
  }));
}

/** A document Pencil just made: nothing on it, or only the one empty "Frame" File › New adds. */
export function isBlankDocument(text: string): boolean {
  if (!/Top-level nodes:/.test(text)) return false; // contents unknown: ask first
  if (/Top-level nodes:\s*(none|no top-level nodes)/i.test(text)) return true;
  const nodes = topLevelNodes(text);
  return (
    nodes.length === 0 || (nodes.length === 1 && nodes[0]?.type === 'frame' && /^frame( \d+)?$/i.test(nodes[0].name))
  );
}

/**
 * Calls one tool on an MCP server over stdio (newline-delimited JSON-RPC): initialize, initialized, tools/call.
 * Resolves with the tool's text content; rejects on a JSON-RPC error, an `isError` result, exit or timeout.
 */
export function callMcpTool(
  server: McpCommand,
  tool: string,
  args: Record<string, unknown> = {},
  timeoutMs = 20_000,
): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn(server.command, server.args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    let err = '';
    let settled = false;
    const finish = (e: Error | null, text?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      child.kill('SIGTERM');
      if (e) fail(e);
      else done(text ?? '');
    };
    const timer = setTimeout(() => finish(new Error(`${tool} timed out after ${timeoutMs} ms`)), timeoutMs);
    const send = (msg: unknown) => {
      try {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      } catch {
        /* exited; handled below */
      }
    };
    child.on('error', (e) => finish(new Error(`could not start ${server.command}: ${e.message}`)));
    child.on('exit', (code) =>
      finish(new Error(`MCP server exited (${code})${err ? `: ${err.trim().slice(-300)}` : ''}`)),
    );
    child.stdin.on('error', () => {});
    child.stderr.on('data', (d) => {
      err = (err + String(d)).slice(-2000);
    });
    child.stdout.on('data', (d) => {
      buf += String(d);
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        const raw = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        nl = buf.indexOf('\n');
        if (!raw) continue;
        let msg: {
          id?: number;
          result?: { content?: { type: string; text?: string }[]; isError?: boolean };
          error?: { message?: string };
        };
        try {
          msg = JSON.parse(raw);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return finish(new Error(msg.error.message ?? 'initialize failed'));
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
        } else if (msg.id === 2) {
          if (msg.error) return finish(new Error(msg.error.message ?? `${tool} failed`));
          const text = (msg.result?.content ?? [])
            .filter((c) => c.type === 'text')
            .map((c) => c.text ?? '')
            .join('\n');
          if (msg.result?.isError) return finish(new Error(text || `${tool} failed`));
          return finish(null, text);
        }
      }
    });
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'shipwright-guard', version: '1' },
      },
    });
  });
}

export type GuardStatus =
  | 'ok'
  | 'checking'
  | 'confirm'
  | 'wrong-document'
  | 'no-document'
  | 'not-running'
  | 'unavailable';

export interface GuardState {
  status: GuardStatus;
  /**
   * The app's design document: the one bound to it (setting app.<id>.penFile), else <app>/docs/06-design/app.pen when
   * it exists, else Pencil's active document once it is used (see `designFile`).
   */
  expected: string;
  /** Pencil's active document, when one is open. */
  active: string | null;
  checkedAt: number;
  message: string;
  /**
   * Pencil runs but new agent connections fail because its socket file (~/.pencil/socket/pencil-desktop.sock) is gone:
   * usually a second Pencil instance quit and removed it. Only quitting Pencil and opening it again fixes it.
   */
  socketGone?: boolean;
}

/** Where the Pencil app listens for agent (MCP) connections. */
export const PENCIL_SOCKET = join(homedir(), '.pencil', 'socket', 'pencil-desktop.sock');

export interface PencilGuardDeps {
  store: Store;
  /** The Pencil MCP server, or null when Pencil is not installed. */
  server: () => McpCommand | null;
  /** Overridable for tests: calls get_app_state. */
  appState?: (server: McpCommand) => Promise<string>;
  /** Whether Pencil's agent socket file exists (default: checks ~/.pencil/socket). */
  socketExists?: () => boolean;
  intervalMs?: number;
}

export interface PencilGuard {
  /** Current verdict for an app (starts a background check when stale). Only `ok` lets a Pencil step start. */
  check(appId: string, appPath: string): GuardState;
  /** Runs a check now and waits for it. */
  probe(appId: string, appPath: string): Promise<GuardState>;
  /** Called when an app that was waiting becomes ready. */
  onReady(fn: (appId: string) => void): () => void;
  state(appId: string): GuardState | null;
  /** The document this app designs in (bound, else its app.pen path). */
  designFile(appId: string, appPath: string): string;
  /** Binds Pencil's active document to the app ("Use this file"); refuses one bound to another app. */
  use(appId: string, appPath: string): Promise<GuardState>;
  close(): void;
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

export const penPath = (appPath: string) => join(appPath, 'docs', '06-design', 'app.pen');
export const penFileKey = (appId: string) => `app.${appId}.penFile`;

/** The exact steps for the person, per verdict. */
export function guardSteps(s: GuardState): string {
  const bound = s.expected && !s.expected.endsWith(`${join('docs', '06-design', 'app.pen')}`) ? s.expected : null;
  if (s.status === 'not-running' && s.socketGone)
    return "Pencil is open but agents can't connect to it (its connection file was removed, usually when a second Pencil window quit). Quit Pencil completely (File › Quit, and the tray icon) and open it again; design starts in the document it has open.";
  if (s.status === 'not-running')
    return 'Pencil is not running. Open the Pencil app; design starts in the document it has open.';
  if (s.status === 'no-document')
    return s.expected && existsSync(s.expected)
      ? `Pencil has no document open. In Pencil choose File › Open and pick ${s.expected} (or File › New for a blank one); design starts there within 30 s.`
      : 'Pencil has no document open. In Pencil choose File › New (or open any blank .pen file); design starts there within 30 s.';
  if (s.status === 'confirm')
    return `Pencil's open document (${s.active}) already has designs. Choose "Use this file" in Shipwright to design there, or open a new document in Pencil.`;
  if (s.status === 'wrong-document')
    return bound
      ? `This app designs in ${bound}. Switch Pencil to that document (File › Open) and keep it active.`
      : `${s.message}. Open another document in Pencil (File › New is fine).`;
  return s.message;
}

export function createPencilGuard(deps: PencilGuardDeps): PencilGuard {
  const { store } = deps;
  const interval = deps.intervalMs ?? 30_000;
  const states = new Map<string, GuardState>();
  const inflight = new Map<string, Promise<GuardState>>();
  const timers = new Map<string, NodeJS.Timeout>();
  const ready = new Set<(appId: string) => void>();
  const appState = deps.appState ?? ((s: McpCommand) => callMcpTool(s, 'get_app_state'));
  const needKey = (appId: string) => `pencil.guard.need.${appId}`;
  /** The bound document, or the app's own app.pen when it exists (the old flow). */
  const boundFile = (appId: string, appPath: string): string | null =>
    store.getSetting<string | null>(penFileKey(appId), null) ??
    (existsSync(penPath(appPath)) ? penPath(appPath) : null);
  /** Name of another app this document is bound to. */
  const ownerOf = (file: string, except: string): string | null => {
    for (const a of store.apps()) {
      if (a.id === except) continue;
      const f = store.getSetting<string | null>(penFileKey(a.id), null) ?? penPath(a.path);
      if (real(f) === real(file)) return a.name;
    }
    return null;
  };

  const settle = (appId: string, st: GuardState, was: GuardState | undefined) => {
    states.set(appId, st);
    const open = store.getSetting<string | null>(needKey(appId), null);
    if (st.status === 'ok') {
      if (open) {
        store.resolveNeed(open, `Pencil has ${st.expected} open`);
        store.setSetting(needKey(appId), null);
      }
      const t = timers.get(appId);
      if (t) clearTimeout(t);
      timers.delete(appId);
      if (was?.status !== 'ok') for (const fn of ready) fn(appId);
      return;
    }
    const app = store.apps().find((a) => a.id === appId);
    const reason =
      st.status === 'not-running'
        ? st.socketGone
          ? 'Pencil needs a restart'
          : 'Pencil is not running'
        : st.status === 'confirm'
          ? "Pencil's open document already has designs"
          : 'Pencil has the wrong document open';
    if (
      !open ||
      !store.needs().some((n) => n.id === open) ||
      was?.status !== st.status ||
      !!was?.socketGone !== !!st.socketGone
    ) {
      if (open) store.resolveNeed(open, 'Superseded by a newer Pencil check');
      const need = store.openNeed({
        appId,
        type: 'HUMAN_ONLY',
        link: `/apps/${appId}/design`,
        title:
          st.status === 'unavailable'
            ? 'Pencil MCP unavailable'
            : st.status === 'confirm'
              ? `Use Pencil's open document for ${app?.name ?? 'the app'}?`
              : st.socketGone
                ? `Restart Pencil for ${app?.name ?? 'the app'}`
                : `Open a document in Pencil for ${app?.name ?? 'the app'}`,
        detail: `${guardSteps(st)}\n\nShipwright checks every ${Math.round(interval / 1000)} s and starts the design step by itself when it matches.`,
      });
      store.setSetting(needKey(appId), need.id);
      store.notify({
        appId,
        source: 'Pencil',
        text: `${app?.name ?? appId}: the Pencil step is waiting. ${guardSteps(st).startsWith(reason) ? guardSteps(st) : `${reason}. ${guardSteps(st)}`}`,
        link: `/apps/${appId}/design`,
      });
    }
    if (!timers.has(appId)) {
      const t = setTimeout(() => {
        timers.delete(appId);
        const a = store.apps().find((x) => x.id === appId);
        if (a) void probe(appId, a.path);
      }, interval);
      t.unref?.();
      timers.set(appId, t);
    }
  };

  const probe = (appId: string, appPath: string): Promise<GuardState> => {
    const running = inflight.get(appId);
    if (running) return running;
    const was = states.get(appId);
    const p = (async (): Promise<GuardState> => {
      const bound = boundFile(appId, appPath);
      const base = { expected: bound ?? penPath(appPath), checkedAt: Date.now() };
      const server = deps.server();
      if (!server)
        return {
          ...base,
          status: 'unavailable',
          active: null,
          message: 'The Pencil MCP server was not found. Install Pencil or set its path in Settings › Tools.',
        };
      try {
        const text = await appState(server);
        const active = activeCanvas(text);
        if (!active) return { ...base, status: 'no-document', active: null, message: 'Pencil has no document open' };
        if (bound) {
          if (real(active) === real(bound))
            return { ...base, status: 'ok', active, message: 'The design file is active' };
          return { ...base, status: 'wrong-document', active, message: `Pencil's active document is ${active}` };
        }
        const owner = ownerOf(active, appId);
        if (owner)
          return {
            ...base,
            status: 'wrong-document',
            active,
            message: `Pencil's active document is ${owner}'s design file`,
          };
        // Nothing bound yet: design in the document Pencil has open. A blank one is taken at once; one with
        // designs on it waits for "Use this file", so no agent draws over existing work.
        if (isBlankDocument(text)) {
          store.setSetting(penFileKey(appId), active);
          return { ...base, expected: active, status: 'ok', active, message: 'Using the new document open in Pencil' };
        }
        return {
          ...base,
          expected: active,
          status: 'confirm',
          active,
          message: `Pencil's open document already has designs. Use it for this app, or open a new document.`,
        };
      } catch (e) {
        const m = (e as Error).message;
        // Pencil answers, but has no document open (its tools need one).
        if (/A file needs to be open|Failed to access file "undefined"/i.test(m))
          return { ...base, status: 'no-document', active: null, message: 'Pencil has no document open' };
        // "transport not connected" with no socket file: Pencil may well be running, but unreachable until restarted.
        const socketGone =
          /transport not connected|failed to connect to running Pencil/i.test(m) &&
          !(deps.socketExists ?? (() => existsSync(PENCIL_SOCKET)))();
        return {
          ...base,
          status: 'not-running',
          active: null,
          socketGone,
          message: socketGone
            ? "Pencil's connection file is missing: quit Pencil and open it again"
            : `Pencil is not running (${m.slice(0, 200)})`,
        };
      }
    })().then((st) => {
      inflight.delete(appId);
      try {
        settle(appId, st, was);
      } catch {
        states.set(appId, st);
      }
      return st;
    });
    inflight.set(appId, p);
    return p;
  };

  return {
    check(appId, appPath) {
      if (store.getSetting<boolean>('pencil.guard', true) === false)
        return {
          status: 'ok',
          expected: boundFile(appId, appPath) ?? penPath(appPath),
          active: null,
          checkedAt: Date.now(),
          message: 'guard off',
        };
      const st = states.get(appId);
      if (st && st.status !== 'ok') return st; // the 30 s timer re-checks
      if (st && Date.now() - st.checkedAt < interval) return st;
      void probe(appId, appPath);
      // A fresh `ok` is needed: report `checking` so the step waits a moment (onReady starts it).
      const checking: GuardState = {
        status: 'checking',
        expected: boundFile(appId, appPath) ?? penPath(appPath),
        active: st?.active ?? null,
        checkedAt: st?.checkedAt ?? 0,
        message: 'Checking which document Pencil has open',
      };
      if (!st) states.set(appId, checking);
      else states.set(appId, { ...st, ...checking });
      return checking;
    },
    probe,
    onReady(fn) {
      ready.add(fn);
      return () => ready.delete(fn);
    },
    state: (appId) => states.get(appId) ?? null,
    designFile: (appId, appPath) => boundFile(appId, appPath) ?? penPath(appPath),
    async use(appId, appPath) {
      const server = deps.server();
      if (!server) throw new Error('The Pencil MCP server was not found');
      const active = activeCanvas(await appState(server));
      if (!active) throw new Error('Pencil has no document open');
      const owner = ownerOf(active, appId);
      if (owner) throw new Error(`That document is ${owner}'s design file`);
      store.setSetting(penFileKey(appId), active);
      return probe(appId, appPath);
    },
    close() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}
