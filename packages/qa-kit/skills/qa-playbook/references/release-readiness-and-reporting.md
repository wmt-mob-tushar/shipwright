# Release readiness and reporting
- **Go or no-go comes from evidence** tied to one build and environment: smoke tests pass, no open P0/P1, critical journeys verified, security, accessibility and performance checks reviewed, migrations tested, flags reviewed, rollback defined with a trigger, monitoring ready.
- List passed, failed, skipped, blocked and **not run** separately. Keep first-attempt failures. A blocked check is not a pass, and a result from an earlier build does not count for a new one. A QA recommendation is not an approval.
- Smoke-test after deploying. Roll back first when the agreed trigger fires.
- **Metrics must drive action:** each has a target, owner and trend. Useful: defect escape rate, flaky rate, requirement coverage, mean time to fix, skipped tests. "Number of tests" is a vanity metric.
- **Reports by audience:** developers need the failing case, evidence and steps; leaders need "are we ready, and what is the risk?". Every red item links to its evidence.
- **New project:** record the real stack, environments, roles, risks and current tests (unknown means say unknown), make a short strategy, cover critical paths first, and capture answers so they are not asked twice.
