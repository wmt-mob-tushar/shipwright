# 5. Data model

Storage is one SQLite file at `~/.shipwright/shipwright.db`, opened with the built-in `node:sqlite`. Migrations are SQL in `packages/store/src/migrations.ts`, applied in order on start and recorded in `schema_migrations`. Secret values are never stored here, only their names. There are no API key rows: agents run on CLI logins only. The tables `usage_hourly` and `context_packs` come from migration 2 (`packages/store/src/migrations.ts`).

## Event log (source of truth)

```sql
events(
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,          -- ISO time
  type       TEXT NOT NULL,          -- e.g. session.started
  app_id     TEXT,                   -- nullable for machine-wide events
  subject    TEXT,                   -- session id, account id…
  data       TEXT NOT NULL           -- JSON, validated by a zod schema per type
)
```

**Event types in Milestone 1**

| Group | Events |
|---|---|
| Machine | `machine.checked`, `machine.fixed` |
| Accounts | `account.added`, `account.usage`, `account.health` |
| Router | `role.updated`, `preset.applied`, `route.decided`, `route.fallback` |
| Sessions | `session.queued`, `session.started`, `session.event`, `session.tokens`, `session.paused`, `session.resumed`, `session.forked`, `session.capped`, `session.blocked`, `session.stopped`, `session.ended`, `session.failed` |
| Needs you | `needs.opened`, `needs.snoozed`, `needs.resolved` |
| Other | `notification.added`, `app.registered`, `app.paused`, `app.stopped` |

## Projections (what screens read)

| Table | Key columns |
|---|---|
| `apps` | id, name, path, status, budget_usd, color |
| `accounts` | id, kind (`claude_login` / `codex_login`), label, owner, config_dir, plan, health, cooling_until, reserve_pct, slots_max |
| `usage` | account_id, window (`5h` / `7d` / `7d_opus` / `7d_sonnet` / `month_usd`), used_pct, resets_at, source, read_at |
| `roles` | role, provider, model, effort, fallback, floor, strategy, cap_turns, cap_fresh_tokens, cap_minutes, mcp |
| `chains` | routing_role, position, account_id, model |
| `sessions` | id, app_id, role, task, cli, account_id, model, effort, cwd, pid, state, parent_id, lineage (`fork` / `handoff` / `resume`), turns, fresh_tokens, cache_read_tokens, output_tokens, cost_usd, started_at, last_event_at, transcript_path, summary |
| `session_lines` | session_id, seq, at, kind (`text` / `tool` / `result` / `error` / `rate_limit` / `system`), text. A ring buffer of the last 2,000 lines per session for the live log |
| `route_decisions` | seq, at, app_id, role, task, picked_account, picked_model, score, reasons (JSON), runners_up (JSON) |
| `needs_you` | id, app_id, type (`SECRET` / `APPROVAL` / `DECISION` / `HUMAN_ONLY`), title, detail, blocks_session, status, snoozed_until |
| `notifications` | id, at, app_id, source, text, read |
| `spend_daily` | day, app_id, provider, model, fresh_tokens, cache_tokens, output_tokens, cost_usd |
| `usage_hourly` | hour, app_id, role, model, input_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens, output_tokens, cost_usd, saved_usd. Primary key (hour, app_id, role, model). Feeds the cache panel on screen 26 |
| `context_packs` | session_id (primary key), app_id, at, title, tokens, budget, items (JSON), left_out (JSON). Index on (app_id, at). One pack per session |
| `settings` | key, value (monthly cap, weights, toggles, preset, `memory.rules`, `accounts.unlinked.<id>`, `session.<id>.pending`) |

Old rows of kind `anthropic_key` or `openai_key` may exist in databases from earlier builds. `Router.loginAccounts()` ignores them.

## Costs

Cost is always **API-equivalent**: tokens × the list price for each model (input, output, cache read, and cache write at 1.25x for 5 minutes or 2x for 1 hour). Plan-quota sessions are priced the same way, so apps can be compared fairly, and Codex rows are labelled "plan quota". The prices live in `packages/router/src/prices.ts` (Claude prices from Anthropic's published table; OpenAI prices entered by the user).
