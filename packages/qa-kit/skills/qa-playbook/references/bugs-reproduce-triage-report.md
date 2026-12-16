# Bugs: reproduce, triage, report
- **Reproduce before theorising.** Capture exact steps, build, environment, device, account, input data, expected vs actual, frequency, locale, time zone, currency and the time it happened. A blank item is your next question; never invent steps.
- **Minimise** one variable at a time and re-run after each cut. Confirm it fails first.
- **Do not close as "cannot reproduce" after one try.** Separate flaky, environment-specific and not reproducible: match the user's data and environment, then repeat. "Sometimes" points at timing, shared data or a race.
- **Regression proof:** the test fails before the fix and passes after it. Removing the fix must turn it red again.
- **Severity is impact, priority is urgency.** Critical: unusable, data loss, security breach. Major: core feature broken. Minor: non-core or a workaround exists. Trivial: cosmetic. All users: Critical or Major = P0, Minor = P1, Trivial = P2. Over 10% of users: P0, P1, P2, P3. Under 10%: P1, P1, P2, P3. Edge case: P1, P2, P3, P3.
- **Write specifically:** "Login fails when the email has a plus sign", not "authentication issues". Lead with what broke and what to do. Keep exact numbers, errors, ids and times. Keep words like "suspected" and "not reproduced". Never invent a percentage or impact: say "impact not measured".
- **Find patterns:** repeated bugs in one area point to a test gap. Postmortems are blameless and end in one to three concrete actions with an owner and date.
