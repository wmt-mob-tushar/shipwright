/**
 * Local backend tooling for Workspace › Services: Docker, the Supabase CLI and its local stack, Docker Compose,
 * Firebase emulators. Every command is read-only except the start/stop jobs, which run only when the person clicks
 * (see ./backend). Spawned with timeouts; output parsed here so tests can feed fixtures.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The binary couldn't be started (missing, not executable). */
  error: string | null;
}

/** Runs a command without a shell, killed after `timeoutMs`. */
export function run(
  bin: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: null, stdout, stderr, timedOut, error: (e as Error).message });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, opts.timeoutMs ?? 15_000);
    child.stdout?.on('data', (d) => {
      if (stdout.length < 2_000_000) stdout += String(d);
    });
    child.stderr?.on('data', (d) => {
      if (stderr.length < 200_000) stderr += String(d);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr, timedOut, error: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, error: null });
    });
  });
}

// ---------- docker ----------

export interface DockerInfo {
  installed: boolean;
  running: boolean;
  version: string | null;
  /** Why it isn't usable, in words. */
  problem: string | null;
}

/** `docker info --format '{{json .}}'`: exit 0 with ServerVersion when the daemon answers. */
export function parseDockerInfo(r: RunResult): DockerInfo {
  if (r.error) return { installed: false, running: false, version: null, problem: 'Docker is not installed' };
  const json = firstJson(r.stdout) as { ServerVersion?: string; ServerErrors?: string[] } | null;
  if (r.code === 0 && json?.ServerVersion)
    return { installed: true, running: true, version: json.ServerVersion, problem: null };
  const err = (json?.ServerErrors?.[0] ?? r.stderr ?? '').trim();
  return {
    installed: true,
    running: false,
    version: null,
    problem: r.timedOut
      ? 'Docker did not answer in time'
      : /permission denied/i.test(err)
        ? 'Docker is installed but this user cannot reach it (add yourself to the docker group)'
        : 'Docker is installed but not running',
  };
}

// ---------- supabase ----------

export interface SupabaseService {
  key: 'api' | 'db' | 'studio' | 'auth' | 'storage' | 'realtime' | 'inbucket' | 'graphql';
  label: string;
  url: string;
  port: number | null;
  healthy: boolean | null;
}
export interface SupabaseLocal {
  /** supabase/config.toml exists in the app folder. */
  initialized: boolean;
  running: boolean;
  services: SupabaseService[];
  /** Postgres URL with the password masked. */
  dbUrl: string | null;
  studioUrl: string | null;
  /** Names of keys the stack prints (values never leave the main process). */
  keys: string[];
  problem: string | null;
}

/** First JSON object or array in text (the CLI may print notices before it). */
export function firstJson(text: string): unknown {
  for (let start = text.search(/[[{]/); start >= 0; ) {
    const end = text.lastIndexOf(text[start] === '{' ? '}' : ']');
    if (end > start)
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        /* a bracket in a notice line: try the next one */
      }
    const next = text.slice(start + 1).search(/[[{]/);
    start = next < 0 ? -1 : start + 1 + next;
  }
  return null;
}

const portOf = (url: string): number | null => {
  try {
    const u = new URL(url);
    return u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  } catch {
    return null;
  }
};

/** postgresql://postgres:secret@127.0.0.1:54322/postgres → postgresql://postgres:••••@127.0.0.1:54322/postgres */
export function maskUrl(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/[^:/@\s]+):([^@\s]+)@/i, '$1:••••@');
}

/**
 * `supabase status -o json`. Keys vary by CLI version (INBUCKET_URL became MAILPIT_URL; S3 and GraphQL were added),
 * so each service looks for any of its names.
 */
export function parseSupabaseStatus(r: RunResult, initialized: boolean): SupabaseLocal {
  const base: SupabaseLocal = {
    initialized,
    running: false,
    services: [],
    dbUrl: null,
    studioUrl: null,
    keys: [],
    problem: null,
  };
  if (!initialized) return { ...base, problem: 'No supabase/config.toml in the app folder yet' };
  if (r.error) return { ...base, problem: 'The Supabase CLI is not installed' };
  const json = firstJson(r.stdout) as Record<string, string> | null;
  if (r.code !== 0 || !json || typeof json !== 'object' || Array.isArray(json)) {
    const why = `${r.stderr}\n${r.stdout}`;
    return {
      ...base,
      problem: r.timedOut
        ? 'supabase status did not answer in time'
        : /cannot connect to the docker daemon|docker daemon is not running|is the docker daemon running/i.test(why)
          ? 'Docker is not running'
          : 'The local stack is stopped',
    };
  }
  const pick = (...names: string[]) => names.map((n) => json[n]).find((v) => typeof v === 'string' && v) ?? null;
  const api = pick('API_URL', 'api_url');
  const services: SupabaseService[] = [];
  const add = (key: SupabaseService['key'], label: string, url: string | null) => {
    if (url) services.push({ key, label, url: key === 'db' ? maskUrl(url) : url, port: portOf(url), healthy: null });
  };
  add('api', 'API', api);
  add('db', 'Database', pick('DB_URL', 'db_url'));
  add('studio', 'Studio', pick('STUDIO_URL', 'studio_url'));
  add('auth', 'Auth', api && `${api.replace(/\/$/, '')}/auth/v1`);
  add('storage', 'Storage', pick('STORAGE_URL') ?? (api && `${api.replace(/\/$/, '')}/storage/v1`));
  add('realtime', 'Realtime', api && `${api.replace(/\/$/, '')}/realtime/v1`);
  add('inbucket', 'Inbucket (email)', pick('INBUCKET_URL', 'MAILPIT_URL', 'inbucket_url'));
  add('graphql', 'GraphQL', pick('GRAPHQL_URL', 'graphql_url'));
  const db = pick('DB_URL', 'db_url');
  return {
    ...base,
    running: true,
    services,
    dbUrl: db ? maskUrl(db) : null,
    studioUrl: pick('STUDIO_URL', 'studio_url'),
    keys: Object.keys(json).filter((k) => /KEY|SECRET/i.test(k)),
  };
}

/** True when something accepts a TCP connection on host:port within `timeoutMs`. */
export function probe(port: number, host = '127.0.0.1', timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ port, host });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

export async function withHealth<T extends { url: string; port: number | null; healthy: boolean | null }>(
  list: T[],
): Promise<T[]> {
  return Promise.all(
    list.map(async (s) => {
      if (s.port == null) return s;
      let host = '127.0.0.1';
      try {
        host = new URL(s.url.replace('••••', 'x')).hostname || host;
      } catch {
        /* keep localhost */
      }
      if (!['127.0.0.1', 'localhost', '0.0.0.0', '::1'].includes(host)) return s;
      return { ...s, healthy: await probe(s.port, host === 'localhost' || host === '0.0.0.0' ? '127.0.0.1' : host) };
    }),
  );
}

// ---------- docker compose ----------

export interface ComposeService {
  name: string;
  image: string | null;
  /** Declared in the compose file ("5432:5432"). */
  ports: string[];
  state: 'running' | 'exited' | 'restarting' | 'paused' | 'created' | 'not created' | string;
  health: string | null;
  status: string | null;
  published: { url: string; target: number; published: number }[];
}

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
const COMPOSE_DIRS = ['', 'backend', 'server', 'api', 'docker'];

/** The app's compose file: in the app folder or a backend/, server/, api/ or docker/ folder. */
export function findCompose(root: string): { dir: string; file: string; rel: string } | null {
  for (const d of COMPOSE_DIRS)
    for (const f of COMPOSE_FILES) {
      const file = join(root, d, f);
      if (existsSync(file)) return { dir: join(root, d), file, rel: d ? `${d}/${f}` : f };
    }
  return null;
}

/** Service names, images and port mappings of a compose file (a small indent reader, enough for `services:`). */
export function parseComposeFile(text: string): { name: string; image: string | null; ports: string[] }[] {
  const out: { name: string; image: string | null; ports: string[] }[] = [];
  const lines = text.split('\n');
  let inServices = false;
  let svcIndent = -1;
  let cur: (typeof out)[number] | null = null;
  let inPorts = false;
  let portsIndent = -1;
  for (const raw of lines) {
    const ln = raw.replace(/\s+#.*$/, '');
    if (!ln.trim() || ln.trim().startsWith('#')) continue;
    const indent = ln.length - ln.trimStart().length;
    if (indent === 0) {
      inServices = /^services\s*:/.test(ln);
      cur = null;
      svcIndent = -1;
      continue;
    }
    if (!inServices) continue;
    if (svcIndent < 0) svcIndent = indent;
    if (indent === svcIndent) {
      const m = /^\s*([\w.-]+)\s*:/.exec(ln);
      if (m) {
        cur = { name: m[1]!, image: null, ports: [] };
        out.push(cur);
      }
      inPorts = false;
      continue;
    }
    if (!cur) continue;
    if (inPorts && indent > portsIndent && /^\s*-/.test(ln)) {
      const p = ln
        .trim()
        .replace(/^-\s*/, '')
        .replace(/^["']|["']$/g, '');
      if (!p.includes(':') || /^\d/.test(p) || /^\$\{/.test(p)) cur.ports.push(p);
      else {
        const pub = /published:\s*["']?(\d+)/.exec(p);
        if (pub) cur.ports.push(pub[1]!);
      }
      continue;
    }
    inPorts = false;
    const img = /^\s*image\s*:\s*["']?([^"'\s]+)/.exec(ln);
    if (img) cur.image = img[1]!;
    if (/^\s*ports\s*:\s*$/.test(ln)) {
      inPorts = true;
      portsIndent = indent;
    }
    const inline = /^\s*ports\s*:\s*\[(.*)\]/.exec(ln);
    if (inline)
      cur.ports.push(
        ...inline[1]!
          .split(',')
          .map((x) => x.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean),
      );
  }
  return out;
}

interface ComposePsRow {
  Name?: string;
  Service?: string;
  Image?: string;
  State?: string;
  Health?: string;
  Status?: string;
  Publishers?: { URL?: string; TargetPort?: number; PublishedPort?: number }[] | null;
}

/** `docker compose ps -a --format json`: a JSON array (older Compose) or one object per line (2.21+). */
export function parseComposePs(stdout: string): ComposePsRow[] {
  const t = stdout.trim();
  if (!t) return [];
  if (t.startsWith('[')) {
    try {
      return JSON.parse(t) as ComposePsRow[];
    } catch {
      return [];
    }
  }
  return t
    .split('\n')
    .map((l) => {
      try {
        return JSON.parse(l) as ComposePsRow;
      } catch {
        return null;
      }
    })
    .filter((x): x is ComposePsRow => !!x);
}

export function composeServices(declared: ReturnType<typeof parseComposeFile>, ps: ComposePsRow[]): ComposeService[] {
  const names = [...new Set([...declared.map((d) => d.name), ...ps.map((p) => p.Service ?? '').filter(Boolean)])];
  return names.map((name) => {
    const d = declared.find((x) => x.name === name);
    const p = ps.find((x) => x.Service === name);
    return {
      name,
      image: p?.Image ?? d?.image ?? null,
      ports: d?.ports ?? [],
      state: p?.State ?? 'not created',
      health: p?.Health || null,
      status: p?.Status ?? null,
      published: (p?.Publishers ?? [])
        .filter((x) => x.PublishedPort)
        .map((x) => ({ url: x.URL ?? '0.0.0.0', target: x.TargetPort ?? 0, published: x.PublishedPort ?? 0 })),
    };
  });
}

// ---------- .env.example ----------

export interface EnvEntry {
  key: string;
  /** Shown value: secrets masked, URLs with their password masked. */
  value: string;
  secret: boolean;
  /** Connection-related (database, cache, backend URL). */
  db: boolean;
}

const SECRET_KEY = /(PASSWORD|PASS|SECRET|TOKEN|PRIVATE|_KEY$|^KEY$|API_KEY|CREDENTIAL)/i;
const DB_KEY = /(DATABASE|^DB_|POSTGRES|MYSQL|MARIADB|MONGO|REDIS|SUPABASE|FIREBASE|SQL|PG)/i;

/** Only template files are read (.env.example, .env.sample, .env.template): never a real .env. */
export function readEnvExample(root: string): { file: string; entries: EnvEntry[] } | null {
  for (const d of COMPOSE_DIRS)
    for (const f of ['.env.example', '.env.sample', '.env.template', 'env.example']) {
      const abs = join(root, d, f);
      if (!existsSync(abs)) continue;
      return { file: d ? `${d}/${f}` : f, entries: parseEnv(readFileSync(abs, 'utf8')) };
    }
  return null;
}

export function parseEnv(text: string): EnvEntry[] {
  const out: EnvEntry[] = [];
  for (const raw of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    const key = m[1]!;
    let v = m[2]!
      .trim()
      .replace(/\s+#.*$/, '')
      .replace(/^["']|["']$/g, '');
    const secret = SECRET_KEY.test(key);
    if (secret && v) v = '••••';
    else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = maskUrl(v);
    out.push({ key, value: v, secret, db: DB_KEY.test(key) || /^[a-z]+:\/\//i.test(m[2]!.trim()) });
  }
  return out;
}

// ---------- firebase ----------

export interface FirebaseEmulator {
  name: string;
  port: number;
  running: boolean | null;
}
export interface FirebaseInfo {
  projectId: string | null;
  rulesFile: string | null;
  rules: string | null;
  emulators: FirebaseEmulator[];
  consoleUrl: string | null;
}

const EMULATOR_PORTS: Record<string, number> = {
  ui: 4000,
  hub: 4400,
  auth: 9099,
  firestore: 8080,
  database: 9000,
  functions: 5001,
  storage: 9199,
  hosting: 5000,
  pubsub: 8085,
};

/** .firebaserc's default project, firebase.json's rules file and emulator ports (defaults when unset). */
export function readFirebase(root: string): FirebaseInfo {
  const json = <T>(rel: string): T | null => {
    try {
      return JSON.parse(readFileSync(join(root, rel), 'utf8')) as T;
    } catch {
      return null;
    }
  };
  const rc = json<{ projects?: Record<string, string> }>('.firebaserc');
  const fb = json<{
    firestore?: { rules?: string } | { rules?: string }[];
    emulators?: Record<string, { port?: number; enabled?: boolean }>;
  }>('firebase.json');
  const projectId = rc?.projects?.default ?? Object.values(rc?.projects ?? {})[0] ?? null;
  const fsCfg = Array.isArray(fb?.firestore) ? fb.firestore[0] : fb?.firestore;
  const rulesFile = fsCfg?.rules ?? (existsSync(join(root, 'firestore.rules')) ? 'firestore.rules' : null);
  let rules: string | null = null;
  if (rulesFile)
    try {
      rules = readFileSync(join(root, rulesFile), 'utf8').slice(0, 64_000);
    } catch {
      rules = null;
    }
  const configured = fb?.emulators ?? {};
  const emulators = Object.entries(configured)
    .filter(([k, v]) => k !== 'singleProjectMode' && typeof v === 'object' && v?.enabled !== false)
    .map(([name, v]) => ({ name, port: v.port ?? EMULATOR_PORTS[name] ?? 0, running: null }))
    .filter((e) => e.port);
  return {
    projectId,
    rulesFile,
    rules,
    emulators,
    consoleUrl: projectId
      ? `https://console.firebase.google.com/project/${encodeURIComponent(projectId)}/overview`
      : null,
  };
}

// ---------- install hints ----------

export const INSTALL_HINTS = {
  docker: {
    linux: 'curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker $USER',
    darwin: 'brew install --cask docker',
    win32: 'winget install Docker.DockerDesktop',
    docs: 'https://docs.docker.com/get-docker/',
  },
  supabase: {
    linux: 'brew install supabase/tap/supabase',
    darwin: 'brew install supabase/tap/supabase',
    win32: 'scoop bucket add supabase https://github.com/supabase/scoop-bucket.git && scoop install supabase',
    docs: 'https://supabase.com/docs/guides/local-development/cli/getting-started',
  },
  firebase: {
    linux: 'curl -sL https://firebase.tools | bash',
    darwin: 'curl -sL https://firebase.tools | bash',
    win32: 'npm install -g firebase-tools',
    docs: 'https://firebase.google.com/docs/cli',
  },
} as const;

/**
 * The install command for this machine. Supabase on Linux without Homebrew: the official release tarball into
 * ~/.local/bin (no sudo, already on Shipwright's PATH), for this CPU. `runnable` = Shipwright may run it for you
 * after you confirm (nothing that needs sudo or a password).
 */
export function hint(
  tool: keyof typeof INSTALL_HINTS,
  sys: { platform?: NodeJS.Platform; arch?: string; hasBrew?: boolean } = {},
): { command: string; docs: string; runnable: boolean } {
  const h = INSTALL_HINTS[tool];
  const platform = sys.platform ?? process.platform;
  const p = platform === 'darwin' || platform === 'win32' ? platform : 'linux';
  if (tool === 'supabase' && p === 'linux' && !sys.hasBrew) {
    const arch = (sys.arch ?? process.arch) === 'arm64' ? 'arm64' : 'amd64';
    return {
      command: `mkdir -p ~/.local/bin && curl -fsSL https://github.com/supabase/cli/releases/latest/download/supabase_linux_${arch}.tar.gz | tar -xz -C ~/.local/bin supabase && ~/.local/bin/supabase --version`,
      docs: h.docs,
      runnable: true,
    };
  }
  const command: string = h[p];
  return { command, docs: h.docs, runnable: !/\bsudo\b|\|\s*(ba)?sh\b/.test(command) };
}
