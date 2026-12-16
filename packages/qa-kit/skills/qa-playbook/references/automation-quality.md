# Automation quality
- **Flaky failures, classify before fixing.** Timing: wait for a condition. Data dependency or order: isolate data. Environment: fix or mark blocked. Time-sensitive: control the clock. Visual: mask or stabilise. External service: stub or use a sandbox. A retry detects flakiness; it does not fix it. A flaky test may be a real app race.
- **Healing:** log what broke, what changed and why. Never silently swap a locator: it may now check a different element. Never weaken an assertion to go green. If a feature was removed, retire its test instead of repairing it.
- **After a redesign:** compare accessibility trees before and after, map old to new by role and name, scope by region when names repeat, verify each locator matches exactly one element.
- **Test smells:** fixed sleeps, order dependency, shared state, real third-party calls, no meaningful assertion (`toBeTruthy`), asserting implementation detail, huge setup, hidden fixtures, duplicated assertions, page objects that assert, skipped tests with no ticket.
- **Migration:** move one module at a time, highest value first, run old and new side by side until parity, and rewrite to the new framework's patterns rather than translating line by line.
- **CI:** fast checks on every push, wider suites on merge and nightly, keep traces and screenshots as evidence, quarantine flaky tests with an owner and expiry.
