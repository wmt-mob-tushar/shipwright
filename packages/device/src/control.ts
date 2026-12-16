/**
 * The local channel between the device MCP server (spawned by an agent CLI) and the Shipwright app, through files
 * in one control folder (env SHIPWRIGHT_DEVICE_CONTROL, default ~/.shipwright/device):
 *
 * - asks/<id>.json: ask_user / request_approval. The app opens a Needs-you item; your answer is written to
 *   asks/<id>.answer.json, which the server is waiting for.
 * - live/<pid>.json (+ <pid>.png): the server's recent tool calls and last screen, for the Device lab's
 *   "agent driving" view. Removed when the server exits.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function controlDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.SHIPWRIGHT_DEVICE_CONTROL || join(env.SHIPWRIGHT_HOME || join(homedir(), '.shipwright'), 'device');
}

const writeAtomic = (file: string, body: string | Buffer) => {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, body);
  renameSync(tmp, file);
};

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------- asks

export interface Ask {
  id: string;
  kind: 'question' | 'approval';
  title: string;
  body: string | null;
  options: string[];
  /** The agent's folder: maps the ask to an app. */
  cwd: string;
  /** Who asks (role and task), and its Shipwright session: set for every agent, not only device QA. */
  role?: string | null;
  task?: string | null;
  sessionId?: string | null;
  at: string;
  pid: number;
}

export interface Answer {
  text: string;
  at: string;
}

const asksDir = (dir: string) => join(dir, 'asks');

/** Written as the answer when the agent stopped waiting: the bridge closes its Needs-you item. */
export const ASK_TIMED_OUT = '__no_answer__';

export function writeAsk(dir: string, a: Omit<Ask, 'id' | 'at' | 'pid'>): Ask {
  mkdirSync(asksDir(dir), { recursive: true });
  const ask: Ask = {
    ...a,
    id: `ask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    at: new Date().toISOString(),
    pid: process.pid,
  };
  writeAtomic(join(asksDir(dir), `${ask.id}.json`), JSON.stringify(ask, null, 1));
  return ask;
}

export const readAsk = (dir: string, id: string): Ask | null =>
  /^ask_[\w]+$/.test(id) ? readJson<Ask>(join(asksDir(dir), `${id}.json`)) : null;

export const readAnswer = (dir: string, id: string): Answer | null =>
  /^ask_[\w]+$/.test(id) ? readJson<Answer>(join(asksDir(dir), `${id}.answer.json`)) : null;

/** Waits for the answer file; null after `timeoutMs`. */
export async function waitAnswer(
  dir: string,
  id: string,
  opts: { timeoutMs?: number; intervalMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<Answer | null> {
  const until = Date.now() + (opts.timeoutMs ?? 30 * 60_000);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (;;) {
    const a = readAnswer(dir, id);
    if (a) return a;
    if (Date.now() >= until) return null;
    await sleep(opts.intervalMs ?? 1500);
  }
}

/** Asks with no answer yet, oldest first. */
export function pendingAsks(dir: string): Ask[] {
  const d = asksDir(dir);
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => /^ask_[\w]+\.json$/.test(f))
    .map((f) => readJson<Ask>(join(d, f)))
    .filter((a): a is Ask => !!a && !existsSync(join(d, `${a.id}.answer.json`)))
    .sort((a, b) => a.at.localeCompare(b.at));
}

export function answerAsk(dir: string, id: string, text: string): void {
  if (!/^ask_[\w]+$/.test(id)) throw new Error('bad ask id');
  mkdirSync(asksDir(dir), { recursive: true });
  writeAtomic(join(asksDir(dir), `${id}.answer.json`), JSON.stringify({ text, at: new Date().toISOString() }));
}

// ---------------------------------------------------------------- live activity

export interface LiveCall {
  at: string;
  tool: string;
  summary: string;
  ok: boolean;
  ms: number;
}

export interface Live {
  pid: number;
  cwd: string;
  profile: string;
  device: string | null;
  startedAt: string;
  updatedAt: string;
  calls: LiveCall[];
  /** Absolute path of the last screen (PNG), if any. */
  shot: string | null;
}

const liveDir = (dir: string) => join(dir, 'live');

export class LiveLog {
  private state: Live;
  private readonly file: string;

  constructor(
    private readonly dir: string,
    init: { cwd: string; profile: string },
  ) {
    mkdirSync(liveDir(dir), { recursive: true });
    this.file = join(liveDir(dir), `${process.pid}.json`);
    const now = new Date().toISOString();
    this.state = { pid: process.pid, ...init, device: null, startedAt: now, updatedAt: now, calls: [], shot: null };
  }

  call(c: Omit<LiveCall, 'at'>, device: string | null): void {
    this.state.calls = [...this.state.calls, { ...c, at: new Date().toISOString() }].slice(-40);
    if (device) this.state.device = device;
    this.flush();
  }

  shot(png: Buffer): void {
    const file = join(liveDir(this.dir), `${process.pid}.png`);
    try {
      writeAtomic(file, png);
      this.state.shot = file;
      this.flush();
    } catch {
      /* best effort */
    }
  }

  private flush(): void {
    this.state.updatedAt = new Date().toISOString();
    try {
      writeAtomic(this.file, JSON.stringify(this.state));
    } catch {
      /* best effort */
    }
  }

  close(): void {
    for (const f of [this.file, join(liveDir(this.dir), `${process.pid}.png`)]) rmSync(f, { force: true });
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Device servers that are running now (stale files from a crash are dropped). */
export function liveSessions(dir: string, isAlive: (pid: number) => boolean = alive): Live[] {
  const d = liveDir(dir);
  if (!existsSync(d)) return [];
  const out: Live[] = [];
  for (const f of readdirSync(d).filter((x) => /^\d+\.json$/.test(x))) {
    const l = readJson<Live>(join(d, f));
    if (!l) continue;
    if (!isAlive(l.pid)) {
      rmSync(join(d, f), { force: true });
      rmSync(join(d, `${l.pid}.png`), { force: true });
      continue;
    }
    if (l.shot && !existsSync(l.shot)) l.shot = null;
    out.push(l);
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export const mtimeMs = (file: string): number => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};
