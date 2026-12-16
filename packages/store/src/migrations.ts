/** Schema migrations, applied in order and recorded in schema_migrations. Never edit a shipped one; add a new one. */
export const MIGRATIONS: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
CREATE TABLE events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  app_id TEXT,
  subject TEXT,
  data TEXT NOT NULL
);
CREATE INDEX events_type ON events(type);
CREATE INDEX events_subject ON events(subject);

CREATE TABLE apps(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
  budget_usd REAL NOT NULL DEFAULT 40, color TEXT NOT NULL DEFAULT '#2A5BD7', created_at TEXT NOT NULL
);

CREATE TABLE accounts(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, owner TEXT NOT NULL DEFAULT 'you',
  config_dir TEXT, key_name TEXT, plan TEXT, health TEXT NOT NULL DEFAULT 'healthy', cooling_until TEXT,
  failures INTEGER NOT NULL DEFAULT 0, reserve_pct REAL NOT NULL DEFAULT 0, slots_max INTEGER NOT NULL DEFAULT 2,
  month_cap_usd REAL, created_at TEXT NOT NULL
);

CREATE TABLE usage(
  account_id TEXT NOT NULL, window TEXT NOT NULL, used_pct REAL NOT NULL, resets_at TEXT, source TEXT NOT NULL,
  read_at TEXT NOT NULL, PRIMARY KEY(account_id, window)
);

CREATE TABLE roles(role TEXT PRIMARY KEY, config TEXT NOT NULL);

CREATE TABLE chains(routing_role TEXT NOT NULL, position INTEGER NOT NULL, account_id TEXT NOT NULL, model TEXT NOT NULL,
  PRIMARY KEY(routing_role, position));

CREATE TABLE sessions(
  id TEXT PRIMARY KEY, app_id TEXT, role TEXT NOT NULL, task TEXT NOT NULL, cli TEXT NOT NULL, account_id TEXT NOT NULL,
  model TEXT NOT NULL, effort TEXT NOT NULL, cwd TEXT NOT NULL, pid INTEGER, state TEXT NOT NULL, parent_id TEXT,
  lineage TEXT NOT NULL DEFAULT 'new', cli_session_id TEXT, turns INTEGER NOT NULL DEFAULT 0,
  fresh_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0, started_at TEXT NOT NULL, last_event_at TEXT NOT NULL, transcript_path TEXT,
  summary TEXT, command TEXT NOT NULL DEFAULT ''
);
CREATE INDEX sessions_state ON sessions(state);

CREATE TABLE session_lines(session_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL,
  text TEXT NOT NULL, PRIMARY KEY(session_id, seq));

CREATE TABLE route_decisions(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, app_id TEXT, role TEXT NOT NULL, task TEXT NOT NULL,
  picked_account TEXT, picked_model TEXT, score REAL, kind TEXT NOT NULL DEFAULT 'pick', reasons TEXT NOT NULL,
  runners_up TEXT NOT NULL
);

CREATE TABLE needs_you(
  id TEXT PRIMARY KEY, app_id TEXT, type TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, secret_name TEXT,
  blocks_session TEXT, status TEXT NOT NULL DEFAULT 'open', snoozed_until TEXT, created_at TEXT NOT NULL
);

CREATE TABLE notifications(id TEXT PRIMARY KEY, at TEXT NOT NULL, app_id TEXT, source TEXT NOT NULL, text TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0);

CREATE TABLE spend_daily(
  day TEXT NOT NULL, app_id TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL, model TEXT NOT NULL,
  fresh_tokens INTEGER NOT NULL DEFAULT 0, cache_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0, PRIMARY KEY(day, app_id, provider, model)
);

CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`,
  },
  {
    id: 2,
    sql: `
CREATE TABLE usage_hourly(
  hour TEXT NOT NULL, app_id TEXT NOT NULL DEFAULT '', role TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0, cache_write_1h_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, saved_usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY(hour, app_id, role, model)
);

CREATE TABLE context_packs(
  session_id TEXT PRIMARY KEY, app_id TEXT, at TEXT NOT NULL, title TEXT NOT NULL, tokens INTEGER NOT NULL,
  budget INTEGER NOT NULL, items TEXT NOT NULL, left_out TEXT NOT NULL
);
CREATE INDEX context_packs_app ON context_packs(app_id, at);
`,
  },
  {
    id: 3,
    sql: `ALTER TABLE notifications ADD COLUMN link TEXT;`,
  },
  {
    id: 4,
    sql: `
CREATE TABLE IF NOT EXISTS cache_entries(
  key TEXT PRIMARY KEY, value TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '', expires_at INTEGER,
  hits INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cache_entries_expires ON cache_entries(expires_at);

CREATE TABLE cache_savings(
  day TEXT NOT NULL, app_id TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY(day, app_id, kind)
);
`,
  },
  {
    id: 5,
    // Providers page: time from launch to the first streamed text or tool line, and time-window scans of sessions.
    sql: `
ALTER TABLE sessions ADD COLUMN first_token_ms INTEGER;
CREATE INDEX IF NOT EXISTS sessions_started ON sessions(started_at);
`,
  },
  {
    id: 6,
    // Ask Rivet: conversations (scope new | app:<id> | all), their messages (parts JSON: attachments, choice chips,
    // plan cards, change sets, status lists) and the proposals Rivet makes, applied only from a button you click.
    sql: `
CREATE TABLE chats(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, scope TEXT NOT NULL, app_id TEXT, session_id TEXT,
  mode TEXT NOT NULL DEFAULT 'guided', status TEXT, brief TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX chats_updated ON chats(updated_at);
CREATE TABLE chat_messages(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'rivet')), text TEXT NOT NULL DEFAULT '', parts TEXT NOT NULL DEFAULT '[]',
  at TEXT NOT NULL
);
CREATE INDEX chat_messages_chat ON chat_messages(chat_id, seq);
CREATE TABLE chat_proposals(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, kind TEXT NOT NULL,
  payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', result TEXT, undo TEXT,
  created_at TEXT NOT NULL, applied_at TEXT
);
CREATE INDEX chat_proposals_chat ON chat_proposals(chat_id);
`,
  },
  {
    id: 7,
    // Where a Needs-you item is answered (the screen its Open button goes to), like notifications.link.
    sql: `ALTER TABLE needs_you ADD COLUMN link TEXT;`,
  },
];
