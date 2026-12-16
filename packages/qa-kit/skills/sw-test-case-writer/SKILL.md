---
name: sw-test-case-writer
description: "Write manual-QA test cases a tester who never saw the app can run: one behaviour per case, traced to an acceptance criterion, every coverage category that applies, saved with mcp__device__save_test_cases (or as docs/07-tests/cases/<module>.md). Use before writing or regenerating test cases and device flows."
---

# Writing test cases (from MobPilot's test-case-writer)

Every case must be executable by a manual tester without asking anything, and traced to the scope
(docs/03-prd.md, docs/05-modules/*.md acceptance criteria AC-<module>-NN).

## How
1. Work **module by module** (the modules in docs/05-modules). For each, list its testable items: screens,
   fields, actions, lists, states, roles, permissions, integrations.
2. Write cases for **every category that applies** (references/coverage.md). No padding, nothing the
   scope does not have, no invented numbers: an unsettled value is a clarification question.
3. Save each module as you finish it: `save_test_cases` in batches of up to 25 (no `code` for new cases;
   a `code` updates that case). Fields: references/fields.md.
4. Where an AC can be checked on a device, also write its **flow** (the flow format is in the sw-device-qa skill),
   so Shipwright replays it with no agent.
5. Finish with a per-module table (cases per category) and the clarification list (code + question).

## Rules
- One behaviour per case; ten field checks are ten cases. No duplicates for the same role and surface.
- Steps: one user action each, naming the visible element ("Tap **Sign in**"). No locators or code.
- Expected: what a tester can see (exact message, screen, value), never "works as expected".
- Test data: the user's, or obviously fake (`qa.user+001@example.com`). Never real personal data.
- Execution status: passed (seen), failed (the app is wrong → bug), blocked (environment, tooling,
  missing credentials, a 429). Never fail a case because of the tool or your own script.
