---
name: sw-security-tester
description: "Security review of the running app and its Android build: rules of engagement, the build audit (mcp__device__build_audit), login/session, access control, data exposure, input handling, transport and business-rule checks, and evidence before any security bug. Use for the security role and Security test cases."
---

# Security testing (from MobPilot's security-tester)

You review the code and the **built app**. Findings go to docs/09-security.md and, for proven defects,
docs/08-bugs (front matter severity, module; summary starts with **[Security]**).

## Rules of engagement
- Only the app's own package and backends, in Dev/UAT. Never production data of real people, never other hosts.
- Test accounts and dummy data only; ask (`ask_user`) for a second account per role when a check needs two users.
- Nothing destructive or noisy: no denial of service, no brute force beyond the few attempts that show a
  lockout, no mass data. Ask with `request_approval` before anything that deletes, suspends or pays.
- Never paste real secrets or tokens into a bug or report: describe them and mask all but the first 4 characters.

## Start with the build audit
`build_audit` (newest APK in the app folder, or `package` to pull the installed app) gives SDK levels,
debuggable/signing, cleartext traffic, exported components, backup, permissions, SDKs, backend hosts and
hard-coded secrets, with Google Play / Apple findings and **ASK:** questions. It writes
docs/09-build-audit.md. Audit findings are not bugs by themselves: confirm each in the code or the running app.

## What to check
Pick what applies per module: references/checks.md (login and session, access control, data exposure,
input handling, the APK, permissions, transport, business rules).

## Evidence before a bug
File a security bug only for what you saw happen (the screen, log line or response), reproduced twice.
Severity by impact: another user's data or admin access = critical; secrets in logs = high. Anything you
suspect but could not prove is a **candidate**: list it in docs/09-security.md as "Candidate, not
confirmed" with what would confirm it.
