---
name: sw-locator-healer
description: "Repair a failing saved device flow or UI test script: classify the failure (selector, timing, flow change, assertion, environment, product bug), inspect the live screen, fix with a stable selector or explicit wait. Use when run_flow or a test run fails, or a selector reports 'healed'."
---

# Healing failing flows and scripts (from MobPilot's locator-healer)

For each failure:
1. **Classify** from the error: **selector** (no match or several), **timing** (not shown yet), **flow
   change** (a new dialog or screen), **assertion** (the app shows another value), **environment** (adb,
   device, emulator, Appium, browser: not yours, not the app's), or **product bug**.
   Environment → stop, mark blocked, say what to fix.
2. **Reproduce live**: `run_flow` with `file` to the failing step, then `get_screen` (elements with stable
   selectors). For scripts, the same state by hand.
3. **Fix by class**
   - selector → the element's unique selector from `get_screen` (id= first, then ~desc, then text=). A
     `healed:` note from the tools already names the replacement: use it.
   - timing → an explicit wait on the right element (`assertVisible` with a timeout); never a long sleep.
   - flow change → add the missing step (dismiss the dialog, accept the permission).
   - assertion → if the documents say the app is wrong it is a **bug**: keep the assertion and `report_bug`;
     otherwise `ask_user`.
4. `save_flow` (same name) and `run_flow` again. Never weaken an assertion to make a product bug pass.
Stop after 3 rounds and summarise what still fails and why.

Selector priority for scripts too: accessibility id / content-desc → resource-id → UiSelector text → XPath
(last). A good selector matches exactly one element (`assert_visible` shows matches).
