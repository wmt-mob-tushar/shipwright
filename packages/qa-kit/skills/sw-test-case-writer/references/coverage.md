# Coverage: every category that applies to each item

- **Functional** (positive): every happy path and valid variation (each role, option, payment method, with
  and without optional fields).
- **Negative**: each invalid input per field (format, type, letters in numbers, expired or used codes, wrong
  credentials, mismatched confirm fields), missing required fields, actions out of order.
- **Boundary**: per limited field: empty, min−1, min, min+1, max−1, max, max+1; zero, negative, very large;
  dates at the edges (today, past, leap day); list sizes 0, 1, many.
- **Edge Case**: leading/trailing spaces, emoji, non-English and RTL text, very long words, pasted text,
  duplicate submits, double/rapid taps, back during loading, session expiry mid-flow, network lost or slow
  mid-action, background/foreground, kill and relaunch mid-flow, rotation, incoming notification, low storage.
- **UI**: layout and alignment, spacing, cut-off or overlapping text (placeholders, labels, dropdown values,
  buttons in full), colours, icons, fonts, keyboard covering fields, small and large screens, large system
  font, dark mode, empty/loading/error states, interaction states (long press, pressed, disabled, focused).
- **Content**: spelling, grammar, capitalisation, consistent terms, hints, button labels, exact error and
  success messages, no lorem ipsum or debug text, number/date/currency formats.
- **Usability**: clear next step, field order and keyboard type, focus moves on, validation at the right
  time, confirmation before destructive actions, back behaviour.
- **Security**: login/logout and session timeout, back after logout, deep links without login, role
  restrictions, other users' data (change an id), masked secrets, OTP/login attempt limits, script or SQL
  text (`<script>alert(1)</script>`, `' OR '1'='1`) stored and shown as plain text. See sw-security-tester.
- **Accessibility**: labels on interactive elements, 48 px touch targets, contrast, reading order, large fonts.
- **Performance**: load and response times (the bound from the documents, else measure and ask), long lists,
  large uploads.
- **Compatibility**: Android versions and screen sizes in scope.
- **Permissions** (as Functional/Negative): allowed, denied, first-time prompt, revoked while in use, one
  case each per runtime permission.
- **Smoke / Regression**: the few critical-path cases are Smoke; cases guarding fixed bugs are Regression.

Data-driven areas (create/view/update/delete per data area): cover every area × operation, the area named
in each title. Phases: a case never needs a later-phase feature.
