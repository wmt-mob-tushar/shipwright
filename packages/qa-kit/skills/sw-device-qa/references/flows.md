# Saved flows (docs/07-tests/flows/*.yaml)

A flow is replayed by Shipwright with no agent before every device QA step, so write one per acceptance
criterion you verified. Maestro-style YAML: a header, `---`, then steps.

```yaml
name: Sign in with email
appId: com.example.pantry
ac: [AC-auth-01, AC-auth-02]
---
- launchApp: { clearState: true }
- tapOn:
    desc: Email
- inputText: qa.user+001@example.com
- tapOn: { id: password }
- inputText: Test-pass-123
- tapOn: "Sign in"
- assertVisible: "Welcome"
- assertNotVisible: text=Sign in
```

Steps: `launchApp` (appId, clearState) · `stopApp` · `tapOn` / `longPressOn` (text, id, desc, selector, index,
point: "50%,80%") · `inputText` · `eraseText` (n) · `pressKey` (back, home, enter…) · `back` · `hideKeyboard` ·
`swipe` (direction, or start/end "x%,y%") · `scroll` · `scrollUntilVisible` (element, direction, timeout) ·
`assertVisible` / `assertNotVisible` (timeout ms) · `waitForVisible` / `extendedWaitUntil` (visible, timeout) ·
`wait` (ms) · `takeScreenshot` (name) · `openLink` (url).

Rules
- Stable selectors only: `id=` first, then `~desc`, then `text=`. Never refs (e3) or pixel coordinates, except
  `point:` for canvas-like areas.
- One flow per behaviour; name the AC ids it proves in `ac`. A flow that needs a logged-in user logs in itself.
- Use the test data the task or the user gave you; otherwise obviously fake values. Never real credentials.
- Keep waits explicit (`assertVisible` with a timeout), never long `wait`s.
- After `save_flow`, `run_flow` it once. A flow that fails because the app is wrong stays as it is: it is the
  regression check for the bug you filed.
