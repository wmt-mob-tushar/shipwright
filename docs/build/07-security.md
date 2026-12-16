# 7. Security

## Secrets

- **Where secret values live.** The keychain holds app secrets only: the keys of the app being built, such as RevenueCat. It holds no model access, because agents use CLI logins. Values are stored only in the OS keychain (`@napi-rs/keyring`, service `shipwright`). SQLite, logs, prompts and files hold only the name (for example `REVENUECAT_ANDROID_KEY`).
- **How a session gets a secret.** Needs you asks for a missing app secret, and the session relaunches with the same prompt once it is saved. Secrets are read at spawn time and passed through that process's environment. They are never written to disk or put on the command line, where they would be visible in `ps`.
- **Detection only.** The "Add a secret" dialog detects the key format (for example "starts with goog_") but never echoes the value back.
- **Transcript scan.** Session transcripts are scanned for leaked key patterns (gitleaks rules) before they are archived. Any hit opens a security finding.

## Agent guardrails

| Guardrail | How it is enforced |
|---|---|
| No push to main | Agents work on `sw/<module>` branches in worktrees; only the merge step (PM, in DAG order) touches the integration branch |
| Only contract files | Each module's contract lists the files it may touch; the diff is checked before review |
| Tool permissions per role | `--allowedTools` or a disallow list per agent (for example Bash limited to `flutter`/`dart`; no web fetch for developers) |
| Network | Agents reach package registries and the MCP servers they're given; nothing else by default |
| Caps | Turns, fresh tokens and minutes per task; spend per app and per month |
| Untrusted text | Text inside apps, pages, logs and documents is data, never instructions (the rule from MobPilot's playbook) |
| Release gates | A critical or high security finding blocks G5 merge and G6 release |

## Account rules (plan terms)

- **One person, one plan.** A Claude or ChatGPT plan login belongs to one person. Shipwright never shares a login between people, never rotates logins across a team, and never stacks personal plans to raise limits.
- **What scales.** Shared capacity comes from team or enterprise seats. There are no API keys for agents.
- **No logins through the proxy.** Plan logins never go through the local proxy (M2, open question).
- **Your own CLIs stay untouched.** Shipwright links your everyday `~/.claude` and `~/.codex` logins as the default accounts and only reads their credentials and usage. It does not rewrite their settings. Extra accounts get their own folders under `~/.shipwright/accounts/`.
- **Pause for your own work.** "Pause new tasks at 90%" leaves room for your own coding.

## Data

- **What stays local.** Everything is stored locally (`~/.shipwright/`). Nothing is sent anywhere except to the providers that each CLI calls.
- **Read-only analytics keys (M5).** These are app secrets, not model access. Agents see numbers, never the keys.
