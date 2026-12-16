/**
 * Ask Rivet: conversations with Rivet, kept in SQLite (migration 6). A chat has a scope (a new app, one app, or all
 * apps), messages from you and from Rivet (text plus parts: attachments, choice chips, plan cards, change sets,
 * status lists, "looked at" chips) and proposals. Rivet only proposes; a proposal changes something when you click
 * its button (chat.confirm). Attached files are copied into the chat's own folder, where Rivet's session reads them.
 */
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { newId, nowIso } from '@shipwright/shared';
import type { Store } from '@shipwright/store';

export type ChatScope = 'new' | 'all' | `app:${string}`;
export type ChatMode = 'guided' | 'autopilot';
export type FileKind = 'pdf' | 'sheet' | 'md' | 'image' | 'other';
export type StatusState = 'done' | 'running' | 'waiting' | 'queued' | 'failed';

export interface ChangeRow {
  appId: string;
  app: string;
  color: string;
  what: string;
  roles: string[];
  teams: string[];
  usd: number;
  phase: string | null;
}

export type Part =
  | { type: 'attachment'; name: string; file: string; kind: FileKind; size: number; note?: string }
  | {
      type: 'choices';
      rows: { key: string; label: string; options: string[]; selected: string | null }[];
    }
  | {
      type: 'plan';
      proposalId: string;
      modules: number;
      modulesNote: string;
      usd: number;
      usdLow: number;
      usdHigh: number;
      hours: number;
      gates: number;
      autoGates: number;
      phases: { id: string; label: string; state: 'run' | 'skip' | 'light' | 'you' }[];
    }
  | { type: 'changeset'; proposalId: string; rows: ChangeRow[]; callout: string | null; usd: number }
  | {
      type: 'status';
      /** change: a change request this line follows (its state is read live when the chat is shown). */
      items: { text: string; state: StatusState; change?: { appId: string; id: string } }[];
    }
  | { type: 'looked'; items: string[] }
  | { type: 'action'; proposalId: string; label: string; summary: string }
  /** Ranked name candidates (suggest_names); each card's "Pick this name" is a proposal. */
  | {
      type: 'names';
      appId: string | null;
      checking: boolean;
      items: {
        proposalId: string;
        name: string;
        tagline: string;
        positioning: string;
        style: string;
        score: number;
        capped: string | null;
        appStore: string;
        play: string;
        domains: { tld: string; status: string }[];
        competitor: string | null;
      }[];
    };

export interface Brief {
  name?: string;
  idea?: string;
  audience?: string;
  mustHave?: string[];
  money?: string;
  brand?: string[];
  brandFrom?: string;
  question?: string;
}

export interface Chat {
  id: string;
  title: string;
  scope: ChatScope;
  appId: string | null;
  sessionId: string | null;
  mode: ChatMode;
  status: string | null;
  brief: Brief;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  seq: number;
  role: 'user' | 'rivet';
  text: string;
  parts: Part[];
  at: string;
}

export type ProposalStatus = 'open' | 'applied' | 'undone' | 'dismissed' | 'failed';

export interface Proposal<P = Record<string, unknown>> {
  id: string;
  chatId: string;
  kind: string;
  payload: P;
  status: ProposalStatus;
  result: unknown;
  undo: unknown;
  createdAt: string;
  appliedAt: string | null;
}

type Row = Record<string, unknown>;

const json = <T>(v: unknown, fallback: T): T => {
  try {
    return v == null ? fallback : (JSON.parse(String(v)) as T);
  } catch {
    return fallback;
  }
};

export const scopeApp = (scope: string): string | null => (scope.startsWith('app:') ? scope.slice(4) : null);

/** The kind of an attached file, from its extension. */
export function fileKind(name: string): FileKind {
  const ext = extname(name).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (['.xlsx', '.xls', '.csv', '.tsv', '.numbers'].includes(ext)) return 'sheet';
  if (['.md', '.markdown', '.txt'].includes(ext)) return 'md';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) return 'image';
  return 'other';
}

/** Files Rivet accepts in a chat (Attach docs). */
export const ATTACH_EXTENSIONS = [
  'pdf',
  'xlsx',
  'xls',
  'csv',
  'tsv',
  'md',
  'markdown',
  'txt',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'svg',
];

/** Where an attached file goes in the app's docs once the app exists ("Where your files go"). */
export function fileDestinations(name: string): string[] {
  const base = basename(name, extname(name))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  switch (fileKind(name)) {
    case 'pdf':
      return ['03-prd seed', '02-research/notes'];
    case 'sheet':
      return [`02-research/${base || 'sheet'}.md`];
    case 'md':
      return [`02-research/notes/${basename(name)}`];
    case 'image':
      return /brand|logo|colou?r|palette|style/i.test(name)
        ? ['06-design/tokens.json']
        : [`06-design/refs/${basename(name)}`];
    default:
      return [`inputs/${basename(name)}`];
  }
}

const toChat = (r: Row): Chat => ({
  id: String(r.id),
  title: String(r.title),
  scope: String(r.scope) as ChatScope,
  appId: (r.app_id as string) ?? null,
  sessionId: (r.session_id as string) ?? null,
  mode: (String(r.mode) === 'autopilot' ? 'autopilot' : 'guided') as ChatMode,
  status: (r.status as string) ?? null,
  brief: json<Brief>(r.brief, {}),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

const toMessage = (r: Row): ChatMessage => ({
  id: String(r.id),
  chatId: String(r.chat_id),
  seq: Number(r.seq),
  role: String(r.role) === 'user' ? 'user' : 'rivet',
  text: String(r.text ?? ''),
  parts: json<Part[]>(r.parts, []),
  at: String(r.at),
});

const toProposal = (r: Row): Proposal => ({
  id: String(r.id),
  chatId: String(r.chat_id),
  kind: String(r.kind),
  payload: json(r.payload, {}),
  status: String(r.status) as ProposalStatus,
  result: json(r.result, null),
  undo: json(r.undo, null),
  createdAt: String(r.created_at),
  appliedAt: (r.applied_at as string) ?? null,
});

/** Chats, their messages and proposals. Emits `change` with the chat id after every write. */
export class ChatStore extends EventEmitter {
  constructor(
    private readonly store: Store,
    /** Folder that holds one folder per chat (attachments, Rivet's working folder). */
    readonly root: string,
  ) {
    super();
    this.setMaxListeners(100);
  }

  private get db() {
    return this.store.db;
  }

  private touch(id: string): void {
    this.db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(nowIso(), id);
    this.emit('change', id);
  }

  folder(chatId: string): string {
    const dir = join(this.root, chatId);
    mkdirSync(join(dir, 'files'), { recursive: true });
    return dir;
  }

  create(input: { title?: string; scope: ChatScope; mode?: ChatMode }): Chat {
    const id = newId('chat_');
    const at = nowIso();
    this.db
      .prepare('INSERT INTO chats(id, title, scope, app_id, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.title?.trim() || 'New chat', input.scope, scopeApp(input.scope), input.mode ?? 'guided', at, at);
    this.folder(id);
    this.emit('change', id);
    return this.get(id)!;
  }

  get(id: string): Chat | undefined {
    const r = this.db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as Row | undefined;
    return r ? toChat(r) : undefined;
  }

  list(limit = 50): Chat[] {
    return (this.db.prepare('SELECT * FROM chats ORDER BY updated_at DESC LIMIT ?').all(limit) as Row[]).map(toChat);
  }

  bySession(sessionId: string): Chat | undefined {
    const r = this.db.prepare('SELECT * FROM chats WHERE session_id = ?').get(sessionId) as Row | undefined;
    return r ? toChat(r) : undefined;
  }

  update(
    id: string,
    patch: Partial<Pick<Chat, 'title' | 'scope' | 'sessionId' | 'mode' | 'status' | 'brief'>>,
  ): Chat | undefined {
    const cur = this.get(id);
    if (!cur) return undefined;
    const next = { ...cur, ...patch };
    this.db
      .prepare(
        'UPDATE chats SET title = ?, scope = ?, app_id = ?, session_id = ?, mode = ?, status = ?, brief = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        next.title,
        next.scope,
        scopeApp(next.scope),
        next.sessionId,
        next.mode,
        next.status,
        JSON.stringify(next.brief ?? {}),
        nowIso(),
        id,
      );
    this.emit('change', id);
    return this.get(id);
  }

  /** Merges fields into the brief Rivet is building (empty values are ignored). */
  mergeBrief(id: string, patch: Brief): Brief {
    const cur = this.get(id)?.brief ?? {};
    const clean = Object.fromEntries(
      Object.entries(patch).filter(
        ([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length),
      ),
    );
    const brief = { ...cur, ...clean };
    this.update(id, { brief });
    return brief;
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM chats WHERE id = ?').run(id);
    rmSync(join(this.root, id), { recursive: true, force: true });
    this.emit('change', id);
  }

  messages(chatId: string): ChatMessage[] {
    return (this.db.prepare('SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY seq').all(chatId) as Row[]).map(
      toMessage,
    );
  }

  message(id: string): ChatMessage | undefined {
    const r = this.db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id) as Row | undefined;
    return r ? toMessage(r) : undefined;
  }

  add(chatId: string, role: 'user' | 'rivet', text: string, parts: Part[] = []): ChatMessage {
    const id = newId('msg_');
    const seq =
      Number(
        (this.db.prepare('SELECT MAX(seq) AS n FROM chat_messages WHERE chat_id = ?').get(chatId) as Row)?.n ?? 0,
      ) + 1;
    this.db
      .prepare('INSERT INTO chat_messages(id, chat_id, seq, role, text, parts, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, chatId, seq, role, text, JSON.stringify(parts), nowIso());
    this.touch(chatId);
    return this.message(id)!;
  }

  setParts(messageId: string, parts: Part[], text?: string): void {
    const m = this.message(messageId);
    if (!m) return;
    this.db
      .prepare('UPDATE chat_messages SET parts = ?, text = ? WHERE id = ?')
      .run(JSON.stringify(parts), text ?? m.text, messageId);
    this.touch(m.chatId);
  }

  /**
   * Rivet's reply for the current turn: text and parts go into Rivet's last message when it comes after your last
   * one, else into a new message. `looked` chips merge into one part.
   */
  reply(chatId: string, add: { text?: string; parts?: Part[] }): ChatMessage {
    const all = this.messages(chatId);
    const last = all[all.length - 1];
    if (last?.role !== 'rivet') return this.add(chatId, 'rivet', add.text?.trim() ?? '', add.parts ?? []);
    const text = add.text?.trim() ? (last.text ? `${last.text}\n\n${add.text.trim()}` : add.text.trim()) : last.text;
    const parts = [...last.parts];
    for (const p of add.parts ?? []) {
      const i = p.type === 'looked' ? parts.findIndex((x) => x.type === 'looked') : -1;
      if (i >= 0 && p.type === 'looked') {
        const prev = parts[i] as Extract<Part, { type: 'looked' }>;
        parts[i] = { type: 'looked', items: [...new Set([...prev.items, ...p.items])].slice(0, 12) };
      } else parts.push(p);
    }
    this.setParts(last.id, parts, text);
    return this.message(last.id)!;
  }

  /** Marks one option of a choice row (you clicked a chip). */
  choose(messageId: string, key: string, option: string): ChatMessage | undefined {
    const m = this.message(messageId);
    if (!m) return undefined;
    const parts = m.parts.map((p) =>
      p.type === 'choices'
        ? {
            ...p,
            rows: p.rows.map((r) => (r.key === key && r.options.includes(option) ? { ...r, selected: option } : r)),
          }
        : p,
    );
    this.setParts(messageId, parts);
    return this.message(messageId);
  }

  /** Copies files into the chat folder; returns attachment parts (duplicate names get a numeric suffix). */
  attach(chatId: string, paths: string[]): Extract<Part, { type: 'attachment' }>[] {
    const dir = join(this.folder(chatId), 'files');
    const out: Extract<Part, { type: 'attachment' }>[] = [];
    for (const src of paths) {
      if (!existsSync(src) || !statSync(src).isFile()) continue;
      const ext = extname(src);
      const stem = basename(src, ext);
      let name = basename(src);
      for (let i = 2; existsSync(join(dir, name)); i++) name = `${stem}-${i}${ext}`;
      copyFileSync(src, join(dir, name));
      out.push({ type: 'attachment', name, file: join(dir, name), kind: fileKind(name), size: statSync(src).size });
    }
    return out;
  }

  /** Every file attached in a chat so far (from your messages). */
  attachments(chatId: string): Extract<Part, { type: 'attachment' }>[] {
    return this.messages(chatId).flatMap((m) =>
      m.parts.filter((p): p is Extract<Part, { type: 'attachment' }> => p.type === 'attachment'),
    );
  }

  propose<P extends Record<string, unknown>>(chatId: string, kind: string, payload: P): Proposal<P> {
    const id = newId('prop_');
    this.db
      .prepare('INSERT INTO chat_proposals(id, chat_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, chatId, kind, JSON.stringify(payload), nowIso());
    this.touch(chatId);
    return this.proposal(id) as Proposal<P>;
  }

  proposal(id: string): Proposal | undefined {
    const r = this.db.prepare('SELECT * FROM chat_proposals WHERE id = ?').get(id) as Row | undefined;
    return r ? toProposal(r) : undefined;
  }

  proposals(chatId: string): Proposal[] {
    return (
      this.db.prepare('SELECT * FROM chat_proposals WHERE chat_id = ? ORDER BY created_at').all(chatId) as Row[]
    ).map(toProposal);
  }

  setProposal(
    id: string,
    patch: { status: ProposalStatus; result?: unknown; undo?: unknown; payload?: Record<string, unknown> },
  ): Proposal | undefined {
    const cur = this.proposal(id);
    if (!cur) return undefined;
    this.db
      .prepare('UPDATE chat_proposals SET status = ?, result = ?, undo = ?, payload = ?, applied_at = ? WHERE id = ?')
      .run(
        patch.status,
        JSON.stringify(patch.result ?? cur.result),
        JSON.stringify(patch.undo ?? cur.undo),
        JSON.stringify(patch.payload ?? cur.payload),
        patch.status === 'applied' ? nowIso() : cur.appliedAt,
        id,
      );
    this.touch(cur.chatId);
    return this.proposal(id);
  }
}
