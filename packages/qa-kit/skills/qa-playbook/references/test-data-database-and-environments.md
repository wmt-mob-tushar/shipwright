# Test data, database and environments
- Each test owns its data, creates only what it needs and cleans up. Where the app cannot delete, tag the record and scope checks to the tag. Never hard-code ids or depend on another test's leftovers.
- Use realistic, diverse dummy data on safe domains (`example.com`), not `test@test.com`. Never use production personal data without anonymising it.
- Make results repeatable: fixed dates, seeded random values, known starting state. Cover every entity state, not just happy-path records: new, active, suspended, deleted, expired, with and without optional fields.
- **Database:** constraints reject bad data (required, unique, foreign key, check); relationships stay consistent after delete; migrations run forward and back on realistic data.
- **Environment parity:** same database engine and version, auth flow, flags, HTTPS and rate limits as production. Note every difference, because a pass on a different setup proves less. Record build, environment and account with each result.
