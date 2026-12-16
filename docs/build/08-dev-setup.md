# 8. Dev setup

## Prerequisites

| Tool | Version | Check |
|---|---|---|
| Bun | 1.3+ | `bun --version` |
| Node | 22.13+ (for `node:sqlite` in tests) | `node --version` |
| git | any recent | `git --version` |
| Claude Code | 2.1+ | `claude --version` |
| Codex CLI | 0.174+ | `codex --version` |
| Android SDK and adb (for device features) | — | `adb devices` |
| Linux: `libsecret` (for the keychain) | — | most desktops have it |

## Run

```bash
cd ~/WMT/WorkSpace/Demo/shipwright
bun install
bun run dev          # starts the Electron app with hot reload
```

## Test

```bash
bun run test         # Vitest: engine packages (parsers, router, store, machine)
bun run build && bun run test:e2e   # Playwright drives the built Electron app; screenshots in apps/desktop/e2e/__screenshots__/actual
SW_LIVE=1 bun run test:e2e          # also runs a real Claude Haiku session from the UI (about one cent)
bun run lint         # Biome
bun run typecheck
```

## Package

```bash
bun run package      # electron-builder: AppImage + deb (Linux), NSIS (Windows)
```

## Docs site

```bash
bun run site         # http://localhost:4800, research docs + build docs
python3 -I build-site.py   # after editing docs/platform.html
```

## Where things live

| Path | What |
|---|---|
| `~/.shipwright/shipwright.db` | SQLite database (event log + projections) |
| `~/.shipwright/accounts/<id>/` | Extra Claude (`CLAUDE_CONFIG_DIR`) and Codex (`CODEX_HOME`) logins |
| `~/.shipwright/skills/`, `~/.shipwright/agents/` | Built-in and generated skills and agent variants |
| `~/.shipwright/workspaces/<session>/` | Prepared guide files for a session (when not inside an app worktree) |
| OS keychain, service `shipwright` | Secret values |
