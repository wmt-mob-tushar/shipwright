/**
 * Live session doctor: watches every agent session's log as it is written and fixes the common ways a run gets
 * stuck, within seconds instead of after a blind re-run. Classes come from real LeafDoc sessions:
 * - permission denials ("This command requires approval", "Permission to use Bash has been denied") for a safe
 *   command inside the session folder → a per-session allow rule (`session.<id>.allow`, read by engine.ts at the
 *   next launch) and a note to the agent; unsafe ones → a note to find another way;
 * - path errors ("File does not exist. Note: your current working directory is …") → the corrected absolute path;
 * - command not found → the PATH fix when the tool is installed, else a Needs-you item with the install command;
 * - Pencil not reachable ("failed to connect to running Pencil app") → Needs-you to open it;
 * - a run that ends with a question for the user and no outputs → Needs-you + notification; the pipeline's redo
 *   waits for it (`doctor.wait.<sessionId>`), and your answer is sent to the agent when you resolve it (not for
 *   sessions marked `session.<id>.nonInteractive`, e.g. the radar's Scout, which retries and then fails instead);
 * - the same error 3 times → the session pauses + Needs-you.
 * Limits, auth and lost transcripts are left to the session manager's recovery (no double handling).
 * Every action is a `system` line "doctor: …" in the session log and a `doctor.action` event. Off with setting
 * `doctor.enabled` = false. See docs/build/11-orchestrator.md.
 */
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { nowIso, type SessionRow } from '@shipwright/shared';
import type { Store } from '@shipwright/store';

export type DoctorClass =
  | 'permission'
  | 'path'
  | 'command'
  | 'pencil'
  | 'question'
  | 'repeat'
  | 'codex-approval'
  | 'handled';

export interface DoctorEvent {
  seq: number;
  at: string;
  sessionId: string;
  appId: string | null;
  cls: DoctorClass;
  /** What the doctor did: allowed, noted, path-fixed, needs-you, paused, skipped, answered. */
  action: string;
  text: string;
}

/** The slice of SessionManager the doctor uses (an EventEmitter with 'line' and 'change'). */
export interface DoctorSessions {
  // biome-ignore lint/suspicious/noExplicitAny: EventEmitter's own listener type
  on(event: string, fn: (...a: any[]) => void): unknown;
  // biome-ignore lint/suspicious/noExplicitAny: EventEmitter's own listener type
  off(event: string, fn: (...a: any[]) => void): unknown;
  emit(event: string, ...a: unknown[]): boolean;
  send(id: string, text: string, opts?: { interrupt?: boolean; queue?: boolean }): unknown;
  pause(id: string): void;
  isLive(id: string): boolean;
}

export interface DoctorDeps {
  store: Store;
  sessions: DoctorSessions;
  /** Absolute path of a CLI on the login-shell PATH, or null. */
  resolveBin: (name: string) => string | null;
  /** Merges the login shell's PATH into the process (engine.fixPath). */
  fixPath?: () => Promise<unknown>;
  /** MCP servers Shipwright gives sessions (their tools may be allowed). */
  mcpServers?: string[];
}

export interface Doctor extends EventEmitter {
  events(limit?: number): DoctorEvent[];
  /** Feeds one log line (the live wiring calls this; tests call it directly). */
  onLine(ev: { sessionId: string; kind: string; text: string }): void;
  /** Feeds one session change. */
  onChange(s: SessionRow | undefined): void;
  close(): void;
}

export const REPEAT_LIMIT = 3;
const OUTPUT_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit|edit|mcp__pencil__execute|pencil:execute)\b/;
const SAFE_TOOLS = new Set([
  'WebFetch',
  'WebSearch',
  'Read',
  'Glob',
  'Grep',
  'Write',
  'Edit',
  'MultiEdit',
  'TodoWrite',
]);
const UNSAFE_CMD =
  /\bsudo\b|\brm\s+-[a-z]*[rf]|\bcurl\b[^|]*\|\s*(ba|z)?sh|\bwget\b[^|]*\|\s*(ba|z)?sh|\bchmod\s+-?R?\s*777|\bmkfs|\bdd\s+if=|>\s*\/dev\/(?!null)|\bgit\s+push\b|--force\b|\bkill(all)?\b|\bshutdown\b|\breboot\b|\bssh\b|\bscp\b/;

/** How to install the CLIs agents ask for most (Linux; brew works on macOS). */
export const INSTALL: Record<string, string> = {
  flutter: 'sudo snap install flutter --classic',
  dart: 'sudo snap install flutter --classic   # dart ships with Flutter',
  bun: 'curl -fsSL https://bun.sh/install | bash',
  node: 'nvm install --lts',
  npm: 'nvm install --lts',
  npx: 'nvm install --lts',
  jq: 'sudo apt install jq',
  rg: 'sudo apt install ripgrep',
  adb: 'sudo apt install adb   # or Android Studio › SDK Manager › Platform-Tools',
  codegraph: 'npm i -g @colbymchenry/codegraph',
  firebase: 'npm i -g firebase-tools',
  supabase: 'npm i -g supabase',
  python3: 'sudo apt install python3',
  pip: 'sudo apt install python3-pip',
  java: 'sudo apt install openjdk-17-jdk',
  gradle: 'sudo apt install gradle',
  maestro: 'curl -fsSL "https://get.maestro.mobile.dev" | bash',
  gh: 'sudo apt install gh',
  glab: 'sudo apt install glab',
};

export interface Classified {
  cls: DoctorClass;
  /** Tool or command named in the message (denied tool, missing command, cwd for a path error). */
  subject?: string;
}

/** Classifies one log line; null when the doctor has nothing to say about it. Pure (tested with real messages). */
/** Commands that are often missing under one name and present under another (Ubuntu ships python3, not python). */
export const STAND_INS: Record<string, string[]> = {
  python: ['python3'],
  pip: ['pip3', 'python3 -m pip'],
  'pip-3': ['pip3'],
  open: ['xdg-open'],
};

export function classify(kind: string, text: string): Classified | null {
  if (!['error', 'stderr', 'result'].includes(kind)) return null;
  const t = text.trim();
  if (!t) return null;
  // Handled elsewhere: account limits and auth (recovery, router), lost transcripts (resume → refresh).
  if (
    /usage limit|rate.?limit|hit your limit|\b429\b|too many requests|try again (at|in)|out of (credits|extra usage)/i.test(
      t,
    ) ||
    /\b401\b|unauthori[sz]ed|invalid api key|not logged in|please run \/login|authentication_error/i.test(t) ||
    /No conversation found with session ID/i.test(t)
  )
    return { cls: 'handled' };
  if (/configured to ask a human for approval|immediately rejects approval requests/i.test(t))
    return { cls: 'codex-approval' };
  if (/failed to connect to running Pencil app|Pencil[^\n]{0,80}transport not connected/i.test(t))
    return { cls: 'pencil' };
  if (kind === 'result') return null;
  const denied =
    /Permission to use (\S+?) has been denied/i.exec(t)?.[1] ??
    /requested permissions? to use (\S+?),? but/i.exec(t)?.[1];
  if (denied || /This command requires approval|haven't granted it yet|permission (was )?denied by the user/i.test(t))
    return { cls: 'permission', ...(denied ? { subject: denied } : {}) };
  const cmd =
    /command not found: ([\w.+-]+)/.exec(t) ??
    /([\w.+-]+): command not found/.exec(t) ??
    /\d+: ([\w.+-]+): not found/.exec(t) ??
    /spawn ([\w.+-]+) ENOENT/.exec(t);
  if (cmd) return { cls: 'command', subject: cmd[1] };
  const cwd = /File does not exist\.?(?: Note: your current working directory is ([^\s]+?)\.?)?(?:\s|$)/i.exec(t);
  if (cwd) return { cls: 'path', subject: cwd[1] };
  if (/ENOENT: no such file or directory|No such file or directory/i.test(t)) return { cls: 'path' };
  return null;
}

/** Conversational roles: their replies go to a chat, never to Needs-you. */
const CHAT_ROLES = new Set(['rivet']);

/** True when a run's final text asks the user for something. */
export function asksUser(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return (
    /\bTo unblock\b|\bI need you to\b|\bI need (your|the owner'?s?|you)\b|\bplease (provide|confirm|let me know|open|install|grant|approve|run|sign in)\b|\b(can|could|would) you\b[^.!\n]*\?|\bShould I\b[^.!\n]*\?|\bDo you want me to\b|\bwaiting (for|on) (you|your)\b|\bneeds? your (approval|input|decision)\b/i.test(
      t,
    ) ||
    // An upper-case BLOCKED status word; a "### Blocked" heading in a restated plan is not a question.
    /(^|[^#\w])BLOCKED\b/.test(t) ||
    /\?\s*$/.test(t)
  );
}

/** The program a shell command runs, past `cd … &&`, env assignments and `rtk`. */
export function programOf(command: string): string | null {
  let parts = command.trim().split(/\s*(?:&&|;)\s*/);
  while (parts.length > 1 && /^cd\s/.test(parts[0] ?? '')) parts = parts.slice(1);
  const words = (parts[0] ?? '').split(/\s+/).filter((w) => !/^\w+=/.test(w));
  const w = words[0] === 'rtk' ? words[1] : words[0];
  return w ? w.replace(/^["']|["']$/g, '') : null;
}

/** A shell command is safe to allow when it has no destructive pattern and every absolute path is in cwd or /tmp. */
export function safeCommand(command: string, cwd: string): boolean {
  if (UNSAFE_CMD.test(command)) return false;
  if (/(^|\s)(~|\$HOME)\b/.test(command)) return false;
  const root = resolve(cwd);
  for (const m of command.matchAll(/(?:^|[\s='"])(\/[^\s'";|&)]+)/g)) {
    const p = resolve(m[1] as string);
    if (p === '/dev/null' || p === '/tmp' || p.startsWith(`/tmp${sep}`)) continue;
    if (p !== root && !p.startsWith(root + sep)) return false;
  }
  return true;
}

/** Finds files named `name` under `root` (skips build and dependency folders), nearest first. */
export function findUnder(root: string, name: string, max = 4): string[] {
  const out: string[] = [];
  const skip = new Set([
    'node_modules',
    '.git',
    'build',
    '.dart_tool',
    '.gradle',
    'Pods',
    '.shipwright',
    'dist',
    'out',
  ]);
  let queue = [root];
  let seen = 0;
  for (let depth = 0; depth < 7 && queue.length && out.length < max; depth++) {
    const next: string[] = [];
    for (const dir of queue) {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }
      for (const e of entries) {
        if (++seen > 20_000) return out;
        const p = join(dir, e);
        if (e === name) out.push(p);
        if (skip.has(e) || e.startsWith('.')) continue;
        try {
          if (statSync(p).isDirectory()) next.push(p);
        } catch {
          /* vanished */
        }
      }
    }
    queue = next;
  }
  return out.slice(0, max);
}

/** Normalised error text for repeat counting: numbers, paths and quoted bits don't make an error new. */
const signature = (cls: string, text: string) =>
  `${cls}:${text
    .replace(/\/[^\s'"`]+/g, '<path>')
    .replace(/`[^`]*`|"[^"]*"|'[^']*'/g, '<q>')
    .replace(/\d+/g, '#')
    .slice(0, 140)}`;

interface Track {
  lastTool: string | null;
  wrote: boolean;
  counts: Map<string, number>;
  acted: Set<string>;
}

export function createDoctor(deps: DoctorDeps): Doctor {
  const { store, sessions } = deps;
  const mcp = new Set(deps.mcpServers ?? ['codegraph', 'pencil', 'device', 'context7']);
  const doctor = new EventEmitter() as Doctor;
  const tracks = new Map<string, Track>();
  const track = (id: string): Track => {
    let t = tracks.get(id);
    if (!t) {
      t = { lastTool: null, wrote: false, counts: new Map(), acted: new Set() };
      tracks.set(id, t);
    }
    return t;
  };
  const enabled = () => store.getSetting<boolean>('doctor.enabled', true) !== false;

  const record = (s: SessionRow, cls: DoctorClass, action: string, text: string) => {
    const line = `doctor: ${text}`;
    try {
      const seq = store.addLine(s.id, 'system', line);
      sessions.emit('line', { sessionId: s.id, seq, kind: 'system', text: line, at: nowIso() });
    } catch {
      /* the log is a convenience */
    }
    const data = { sessionId: s.id, appId: s.appId, cls, action, text };
    const seq = store.event('doctor.action', data, { appId: s.appId, subject: s.id });
    const ev: DoctorEvent = { seq, at: nowIso(), ...data };
    doctor.emit('event', ev);
    return ev;
  };
  const tell = (id: string, text: string, interrupt = false) => {
    try {
      sessions.send(id, `[Shipwright doctor] ${text}`, { interrupt });
    } catch {
      /* the session went away */
    }
  };
  const needYou = (s: SessionRow, type: 'DECISION' | 'HUMAN_ONLY', title: string, detail: string) => {
    const need = store.openNeed({ appId: s.appId, type, title, detail, blocksSession: s.id });
    store.setSetting(`doctor.wait.${s.id}`, need.id);
    store.notify({
      appId: s.appId,
      source: 'Doctor',
      text: `${s.role} · ${s.task}: ${title}`,
      link: `/agents/sessions?id=${s.id}`,
    });
    return need;
  };
  const allow = (s: SessionRow, rule: string) => {
    const key = `session.${s.id}.allow`;
    const cur = store.getSetting<string[]>(key, []);
    if (!cur.includes(rule)) store.setSetting(key, [...cur, rule]);
  };

  const onPermission = (s: SessionRow, t: Track, subject: string | undefined) => {
    const [name = subject ?? '', ...rest] = (t.lastTool ?? '').split(' ');
    const tool = subject && subject !== 'Bash' ? subject : name || subject || 'Bash';
    const detail = rest.join(' ');
    if (tool === 'Bash' || tool === 'shell') {
      const prog = programOf(detail);
      if (!prog || !detail) {
        record(s, 'permission', 'skipped', 'a command was denied but its text was not in the log');
        return;
      }
      if (!safeCommand(detail, s.cwd)) {
        record(s, 'permission', 'noted', `left \`${detail.slice(0, 120)}\` denied (outside ${s.cwd} or destructive)`);
        tell(
          s.id,
          `\`${detail.slice(0, 200)}\` needs a human's approval and will not be allowed. Don't retry it; do the task another way inside ${s.cwd}, or say exactly what you need in your reply.`,
        );
        return;
      }
      if (/^\s*cd\s/.test(detail) || /&&|;|\|/.test(detail)) {
        allow(s, `Bash(${prog}:*)`);
        record(s, 'permission', 'allowed', `allowed Bash(${prog}:*) for this session; asked for plain commands`);
        tell(
          s.id,
          `Your working directory is already ${s.cwd}. Run commands one at a time without \`cd … &&\`, pipes or \`;\` (compound commands need approval). \`${prog}\` is now allowed for this session.`,
          true,
        );
        return;
      }
      allow(s, `Bash(${prog}:*)`);
      record(s, 'permission', 'allowed', `allowed Bash(${prog}:*) for this session (inside ${s.cwd})`);
      tell(
        s.id,
        `\`${prog}\` is now allowed in this session. Run \`${detail.slice(0, 200)}\` again and carry on.`,
        true,
      );
      return;
    }
    const server = /^mcp__([^_]+(?:-[^_]+)*)__/.exec(tool)?.[1];
    if (server && !mcp.has(server)) {
      allow(s, 'WebFetch');
      allow(s, 'WebSearch');
      record(s, 'permission', 'noted', `${tool} is not available here; allowed WebFetch/WebSearch instead`);
      tell(
        s.id,
        `The ${server} MCP tools are not available in Shipwright sessions. Use WebFetch / WebSearch instead (now allowed), then carry on.`,
        true,
      );
      return;
    }
    if (server || SAFE_TOOLS.has(tool)) {
      allow(s, server ? `mcp__${server}` : tool);
      record(s, 'permission', 'allowed', `allowed ${server ? `mcp__${server}` : tool} for this session`);
      tell(s.id, `${tool} is now allowed in this session. Call it again and carry on.`, true);
      return;
    }
    record(s, 'permission', 'noted', `${tool} denied; not a tool the doctor allows by itself`);
  };

  const onPath = (s: SessionRow, t: Track, cwdSaid: string | undefined) => {
    const [, ...rest] = (t.lastTool ?? '').split(' ');
    const tried = rest.join(' ').trim();
    const cwd = cwdSaid && existsSync(cwdSaid) ? cwdSaid : s.cwd;
    if (!tried || /\s/.test(tried) || tried.length > 300) {
      record(s, 'path', 'noted', `a path was not found; reminded the agent its folder is ${cwd}`);
      tell(s.id, `Your working directory is ${cwd}. Use absolute paths under it.`);
      return;
    }
    const found = findUnder(s.cwd, basename(tried)).filter((p) => resolve(p) !== resolve(cwd, tried));
    if (found.length) {
      const best = found[0] as string;
      record(s, 'path', 'path-fixed', `${tried} → ${best}`);
      tell(
        s.id,
        `${tried} does not exist. Your working directory is ${cwd}; the file is at ${best}${found.length > 1 ? ` (also: ${found.slice(1).join(', ')})` : ''}. Use that absolute path.`,
      );
    } else {
      const abs = isAbsolute(tried) ? tried : resolve(cwd, tried);
      const inside = !relative(s.cwd, abs).startsWith('..');
      record(s, 'path', 'noted', `${tried} does not exist anywhere under ${s.cwd}`);
      tell(
        s.id,
        `${tried} does not exist and no file named ${basename(tried)} is under ${s.cwd}. Your working directory is ${cwd}.${inside ? ` If the task asks for it, create it at ${abs}.` : ` Stay inside ${s.cwd}.`}`,
      );
    }
  };

  const onCommand = (s: SessionRow, name: string) => {
    const at = deps.resolveBin(name);
    if (at) {
      void deps.fixPath?.();
      record(s, 'command', 'path-fixed', `${name} is installed at ${at}; PATH refreshed`);
      tell(s.id, `\`${name}\` is installed at ${at} but was not on your PATH. Use the full path ${at}.`);
      return;
    }
    // A missing name with a standard stand-in on this machine (python → python3): tell the agent, ask nobody.
    for (const alt of STAND_INS[name] ?? []) {
      const altAt = deps.resolveBin(alt.split(' ')[0] as string);
      if (!altAt) continue;
      record(s, 'command', 'path-fixed', `${name} is not installed; ${alt} is (${altAt})`);
      tell(
        s.id,
        `\`${name}\` is not installed here, but \`${alt}\` is (${altAt}). Use \`${alt}\` instead of \`${name}\`.`,
      );
      return;
    }
    const key = `doctor.install.${name}`;
    const open = store.getSetting<string | null>(key, null);
    if (open && store.needs().some((n) => n.id === open)) {
      record(s, 'command', 'noted', `${name} is not installed (already in Needs you)`);
    } else {
      const cmd = INSTALL[name] ?? `sudo apt install ${name}   # or your package manager`;
      const need = needYou(
        s,
        'HUMAN_ONLY',
        `Install ${name}`,
        `${s.role} · ${s.task} needs \`${name}\`, which is not installed on this machine.\n\nRun:\n\n    ${cmd}\n\nThen resolve this item; the agent carries on.`,
      );
      store.setSetting(key, need.id);
      record(s, 'command', 'needs-you', `${name} is not installed; asked you to install it (${cmd})`);
    }
    tell(
      s.id,
      `\`${name}\` is not installed. Don't try to install it yourself; finish what you can without it and say what is left.`,
    );
  };

  const onPencil = (s: SessionRow) => {
    needYou(
      s,
      'HUMAN_ONLY',
      'Open Pencil',
      'The designer could not reach the Pencil app. Open Pencil with a document open (File › New is fine, or the design file this app already uses). Then resolve this item; the designer carries on.',
    );
    record(s, 'pencil', 'needs-you', 'Pencil is not reachable; asked you to open it');
    tell(s.id, 'Pencil is not reachable. Stop now without retrying; say in your reply that Pencil must be open.');
  };

  const onLine = (ev: { sessionId: string; kind: string; text: string }) => {
    if (ev.kind === 'system' && ev.text.startsWith('doctor:')) return;
    const t = track(ev.sessionId);
    if (ev.kind === 'system' && /^(Started|Resumed|Forked) on /.test(ev.text)) {
      t.wrote = false;
      return;
    }
    if (ev.kind === 'tool') {
      t.lastTool = ev.text;
      if (OUTPUT_TOOLS.test(ev.text)) t.wrote = true;
      return;
    }
    if (!enabled()) return;
    const c = classify(ev.kind, ev.text);
    if (!c || c.cls === 'handled') return;
    const s = store.session(ev.sessionId);
    if (!s) return;
    try {
      const sig = signature(c.cls, ev.text);
      const n = (t.counts.get(sig) ?? 0) + 1;
      t.counts.set(sig, n);
      if (n === REPEAT_LIMIT) {
        if (sessions.isLive(s.id)) sessions.pause(s.id);
        needYou(
          s,
          'HUMAN_ONLY',
          `Same error ${REPEAT_LIMIT}× — paused`,
          `${s.role} · ${s.task} hit the same error ${REPEAT_LIMIT} times and was paused:\n\n${ev.text.slice(0, 800)}\n\nFix the cause (or tell the agent what to do in your reply), then resolve this item; the agent resumes with your reply.`,
        );
        record(s, 'repeat', 'paused', `same ${c.cls} error ${REPEAT_LIMIT}×; paused and asked you`);
        return;
      }
      if (n > REPEAT_LIMIT) return;
      // One action per distinct problem; repeats only count.
      const once = `${c.cls}:${c.subject ?? ''}:${t.lastTool ?? ''}`;
      if (t.acted.has(once)) return;
      t.acted.add(once);
      if (c.cls === 'permission') onPermission(s, t, c.subject);
      else if (c.cls === 'path') onPath(s, t, c.subject);
      else if (c.cls === 'command' && c.subject) onCommand(s, c.subject);
      else if (c.cls === 'pencil') onPencil(s);
      else if (c.cls === 'codex-approval')
        record(
          s,
          'codex-approval',
          'noted',
          'Codex asked for approval in a non-interactive run; launches pass approval_policy="never", so the next run of this session goes through',
        );
    } catch (e) {
      try {
        record(s, c.cls, 'skipped', `could not act: ${(e as Error).message}`);
      } catch {
        /* never break the session */
      }
    }
  };

  const onChange = (s: SessionRow | undefined) => {
    if (s?.state !== 'ended' || !enabled()) return;
    const t = tracks.get(s.id);
    if (t?.wrote) return;
    if (store.getSetting<string | null>(`doctor.wait.${s.id}`, null)) return;
    // Non-interactive tasks (the radar's Scout) handle a run without outputs themselves: retry, then fail.
    if (store.getSetting<boolean>(`session.${s.id}.nonInteractive`, false)) return;
    // Chat sessions (Ask Rivet) end every reply waiting for you: that is the chat, not a blocked step.
    if (CHAT_ROLES.has(s.role)) return;
    const lines = store.lines(s.id, 0, 5000);
    let start = 0;
    for (let i = lines.length - 1; i >= 0; i--)
      if (lines[i]?.kind === 'system' && /^(Started|Resumed|Forked) on /.test(lines[i]?.text ?? '')) {
        start = i;
        break;
      }
    const run = lines.slice(start);
    if (!t && run.some((l) => l.kind === 'tool' && OUTPUT_TOOLS.test(l.text))) return;
    const last = [...run].reverse().find((l) => l.kind === 'text');
    const final = s.summary || last?.text || '';
    if (!asksUser(final)) return;
    try {
      needYou(
        s,
        'DECISION',
        'The agent is asking you',
        `${s.role} · ${s.task} stopped without writing anything and asks:\n\n${final.slice(-1500)}\n\nResolve this item with your answer; Shipwright sends it to the agent and the step carries on. The pipeline does not re-run the step meanwhile.`,
      );
      record(s, 'question', 'needs-you', 'ended asking you a question without outputs; waiting for your answer');
    } catch {
      /* never break the session */
    }
  };

  // Your answer to a doctor Needs-you item goes to the agent, which resumes.
  const offEvent = store.onEvent((e) => {
    if (e.type !== 'needs.resolved' || !e.subject) return;
    let note = '';
    try {
      note = String((JSON.parse(e.data) as { note?: string }).note ?? '');
    } catch {
      /* no note */
    }
    const needId = e.subject;
    setTimeout(() => {
      for (const ev of store.events({ type: 'needs.opened', subject: needId, limit: 1 })) {
        let sid: string | null = null;
        try {
          sid = (JSON.parse(String(ev.data)) as { blocksSession?: string | null }).blocksSession ?? null;
        } catch {
          sid = null;
        }
        if (!sid || store.getSetting<string | null>(`doctor.wait.${sid}`, null) !== needId) continue;
        store.setSetting(`doctor.wait.${sid}`, null);
        const s = store.session(sid);
        if (!s) continue;
        const answer = note && !/^(done|resolved|ok)$/i.test(note.trim()) ? note.trim() : null;
        const tr = tracks.get(sid);
        tr?.counts.clear();
        tr?.acted.clear();
        record(
          s,
          'question',
          'answered',
          answer ? `sent your answer: ${answer.slice(0, 200)}` : 'you resolved it; asked the agent to carry on',
        );
        tell(
          sid,
          answer
            ? `The owner answered: ${answer}\n\nCarry on with the task.`
            : 'The owner has dealt with it. Carry on with the task.',
        );
      }
    }, 0);
  });

  const lineFn = (ev: { sessionId: string; kind: string; text: string }) => onLine(ev);
  const changeFn = (s?: SessionRow) => onChange(s);
  sessions.on('line', lineFn);
  sessions.on('change', changeFn);

  doctor.onLine = onLine;
  doctor.onChange = onChange;
  doctor.events = (limit = 200) =>
    store.events({ type: 'doctor.action', limit }).map((r) => {
      const d = JSON.parse(String(r.data)) as Omit<DoctorEvent, 'seq' | 'at'>;
      return { seq: Number(r.seq), at: String(r.at), ...d };
    });
  doctor.close = () => {
    sessions.off('line', lineFn);
    sessions.off('change', changeFn);
    offEvent();
  };
  return doctor;
}
