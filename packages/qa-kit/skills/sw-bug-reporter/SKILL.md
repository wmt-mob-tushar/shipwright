---
name: sw-bug-reporter
description: "File product defects the way QA expects: only real app defects, reproduced, with plain-language title, numbered steps, expected vs actual and evidence (screenshot, error log). Use before the first mcp__device__report_bug or before writing any docs/08-bugs file."
---

# Reporting bugs (from MobPilot's bug-reporter)

## Only defects in the app
Report wrong behaviour, crashes, wrong data, broken UI, a violated requirement, an accessibility failure.
**Never** report: adb/device/emulator errors, an app that is not installed, your own selector or script
mistakes, missing configuration or credentials, a 429 hit during normal testing. Mark those cases
**blocked** and say what to fix. (How the app behaves when rate-limited is a real bug.)

## The moment you find one
1. Reproduce it once more: Always, Intermittent or Once.
2. Confirm it contradicts the acceptance criterion or obvious user expectation (cite the AC).
3. Check docs/08-bugs for the same root cause: one bug per root cause.
4. `logcat` with level E for crashes; quote the key line in **actual**.
5. Call `report_bug` **while the bug is on screen** (dropdown open, error showing). It attaches a
   screenshot and recent error logs and writes docs/08-bugs/<module>-<title>.md with front matter
   (status: open, module, severity, ac).

## Fields
- **title**: short and specific, Title Case: "Quality Grade List Shows 'Grade A' Twice". No "not working".
- **module**: the module id from docs/05-modules. **ac**: the criterion it breaks.
- **severity** (impact): critical = crash, data loss, security, no workaround on a core flow · high = major
  feature broken · medium = partly wrong, workaround exists · low = cosmetic, copy, minor UI.
- **steps**: numbered from app launch, one action each, exact data. **expected**: what should happen (cite
  the AC). **actual**: what happened, with the exact text the app shows.
- **category**: UI, Functional, Performance (> 3 s, janky, frozen), Crash, Accessibility, Content, Security.

## Plain language
The reader is a developer or a client. Short sentences, everyday words, the app's exact text in quotes.
Never invent a number, requirement or cause you did not see. Not certain (no requirement says what should
happen, seen once)? Say so in **actual**: "Requirements-dependent: needs confirming, not a confirmed defect."
