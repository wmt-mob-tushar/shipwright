# API and integrations
- Check each endpoint's happy path **and** documented errors: 400 malformed, 401, 403, 404, 409, 422 with field details, 429 with `retry-after`. Assert no forbidden side effect after a rejected request.
- **Lifecycle:** create, read, update, delete, then confirm it is gone. **Pagination:** first page metadata, out-of-range page, invalid page size. **Files:** upload types and limits, download headers.
- **Contract:** status, response shape, required fields, types, `content-type`, cache and CORS headers. A changed or missing field is a breaking change for the app.
- **Auth:** login, invalid credentials, expiry, logout really revokes on the server, role boundaries. Clearing a client cookie does not prove the server revoked the session.
- **Idempotency:** repeating PUT or DELETE keeps the intended state. A retried "create" or payment after a lost response must not make two.
- **Third parties:** prefer the provider's sandbox. A stub must also fail realistically: 429, 500, timeouts, malformed bodies. Webhooks are delivered more than once and out of order.
- Test against a test environment, clean up what you create, and treat response time as a checkable result.
