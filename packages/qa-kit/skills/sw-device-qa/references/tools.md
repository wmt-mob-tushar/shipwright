# Device tools (mcp__device__*)

| Tool | Use it for | Notes |
|---|---|---|
| list_devices | Which phones/emulators are connected | Pass `device` (serial) to other tools only when several are connected |
| get_screen | The current screen as numbered elements | `e3 Button "Sign in" @540,1070 tap → id=btn_sign_in`; mode tree/xml; screenshot: true adds a small image |
| tap | Tap by `ref`, `selector` (self-healing) or `x`,`y` | `long: true` long press; `screen: true` returns the new screen |
| type_text | Type, optionally into `ref`/`selector` first | `clear`, `submit` (Enter), newlines press Enter |
| swipe | `direction` up/down/left/right or x1,y1 → x2,y2 | up scrolls the content down |
| press | BACK, HOME, ENTER, APP_SWITCH, DEL… | |
| launch_app | Start a package (force-stops first) | `clearState: true` = fresh install state |
| install_app | Install an APK | Default: newest build under build/app/outputs or android/app/build/outputs |
| permissions | Runtime permissions of a package; `grant` / `revoke` one | Android stops the app on revoke |
| wait_for | Wait for an element (or `gone: true`) | Default 8 s, max 60 s |
| assert_visible | Several selectors in one dump | ✔/✖ per selector |
| run_flow | Run saved flows (all, or `file`), or an inline `yaml` | Returns failing step, screenshot path, error logs, healed selectors |
| save_flow | Save a flow to docs/07-tests/flows | Validates syntax; warns about AC ids not in docs/05-modules |
| screenshot | Evidence image in .shipwright/device/shots | Costs image tokens: visual bugs only |
| logcat | Recent device log | `level: "E"` for crashes; `contains` filters |
| report_bug | docs/08-bugs/<module>-<title>.md | Adds a screenshot and error logs by itself |
| save_test_cases | docs/07-tests/cases/<module>.md | Numbers TC_<MODULE>_<NNN> |
| ask_user / request_approval | Questions and plans, answered in Shipwright (Needs you) | Waits for the answer |
| build_audit | Static APK audit | Writes docs/09-build-audit.md |

## Selectors
`text=Sign in` exact · `text~=sign` contains, any case · `~Close` content-desc · `id=login` (short or full id)
· `android=new UiSelector()…` · `//Class[@text="x"]` · plain text tries text, desc, then id. When the exact
selector misses, the tools try the same words in any case, then contains, then a resource id made of the
same words, and say `healed: …` — update saved flows with the suggested selector.
