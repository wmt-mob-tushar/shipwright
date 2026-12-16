# Checks beyond flows (from MobPilot's QA workflow)

## Interaction states: every tappable element, not only that it works
- **Long press** buttons, cards, list rows and icons (`tap` with `long: true`, then `get_screen` with
  `screenshot: true`): shadow or outline left behind, ripple spilling outside rounded corners, wrong pressed
  colour, text shifting, an unexpected context menu or selection, or nothing when something should happen
  is a **UI** bug.
- **Double tap and rapid taps** on submit/next/pay: no duplicate records, no double navigation, no crash.
- **Disabled, focused, selected** look different and disabled cannot be tapped.

## Cut-off text: read every word
Placeholders ("Sel…" instead of "Select unit"), labels, buttons, dropdown values, chips, tabs, rows, toasts
and errors must show in full. Text ending in "…", clipped, cut mid-letter or under an icon is a **UI** bug
when the full text fits the field's purpose. Check again in the error state and with long values. A long
product name shortened in a list (full on the detail screen) is fine.

## Permissions: with AND without each runtime permission
For each runtime permission the feature uses (camera, location, photos, notifications, microphone,
contacts; list them with `permissions`), one case each: **allowed** (feature works) · **denied** (the app explains and offers a way to
allow; no crash or blank screen) · **first-time prompt** at the right moment, "Don't allow" then "Allow" ·
**revoked while in use** (Android stops the app; relaunch recovers). Grant or revoke with the
`permissions` tool; name the permission in each case.

## Rate limits: few requests, and a 429 blocks the case
Log in once per role and keep the session; group cases by role; don't relaunch between cases. Cases that
test a limit on purpose (OTP, wrong password) go last. On an unexpected 429: stop sending requests (no
retry loops, no switching accounts), mark the case blocked with "Rate limited (429): <request>, retry after
<time>", and `ask_user` whether to wait. How the app behaves when blocked (no message, crash, logout) is a
real bug; the 429 itself is not.

## Empty, error and offline states
Each AC's screen with no data, with a server error and offline (airplane mode, then back): a clear message
and a way forward, no spinner forever, no crash. Kill and relaunch mid-flow; background and foreground.
