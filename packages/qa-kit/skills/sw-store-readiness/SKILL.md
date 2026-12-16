---
name: sw-store-readiness
description: "Store readiness of an Android/iOS build: run the APK audit (mcp__device__build_audit) and turn its Google Play / Apple findings into a release checklist (target SDK, debuggable/signing, restricted permissions with declarations, data safety vs SDKs, account deletion, payments, 16 KB pages). Use for the store role and before a store submission."
---

# Store readiness (from MobPilot's build audit)

1. `build_audit` on the release build (or `package` to pull the installed app). It writes
   docs/09-build-audit.md and returns the findings with **ASK:** questions, store rules dated in the report.
2. For each finding, decide: **fix** (the team must change the build), **declare** (Play Console / App
   Store Connect form, e.g. a restricted permission or data-safety entry), **accepted** (intended), or
   **not applicable**. Ask the user (`ask_user`) only the ASK: questions the documents don't answer.
3. Release blockers to check every time:
   - Target SDK meets Google Play's current requirement; not debuggable; not test-only; release-signed (not the debug cert).
   - Restricted permissions (SMS, call log, all-files access, background location, exact alarms, QUERY_ALL_PACKAGES,
     accessibility) have a core-feature reason and a declaration, or are removed.
   - Data safety / privacy labels match the SDKs found (analytics, ads, attribution, crash, session replay).
   - Account deletion in app and on the web when accounts can be created.
   - Digital goods use Play Billing / StoreKit; physical goods and services may use other payments.
   - 64-bit native libraries aligned for 16 KB pages; no non-production backend hosts in the release build.
   - Notifications: POST_NOTIFICATIONS asked in context on Android 13+.
4. Write the checklist into the store document your task names: item, status (pass, fix, declare,
   question), where it is fixed or declared. Never paste secrets from the audit; it masks them already.
