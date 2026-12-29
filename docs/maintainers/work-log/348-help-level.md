# 348: Choose how much the app does for you

**What it does.** The first page asks "How much should the app do for you?" with two buttons: **Do it for me** (marked as suggested, not picked) and **Let me decide**. Until it is answered, the main process refuses every card channel, so nothing on a card is read, scanned, copied or written. The side panel has **How much it does**, which changes the answer at once. The answer is saved in the app's data folder (`help-level.json`). A damaged or unknown file asks again. When the handheld helper is on a card, the answer is also written to that card's `settings.conf` as `help=`, in the existing settings save only.

**Files.**
- `src/core/help-level.ts`, `src/main/help-level.ts`: the answer, its handlers, `installHelpGate()`.
- `src/main/index.ts`, `src/preload/index.ts`: gate wiring, `window.studio.helpLevel`.
- `src/renderer/src/help-level/`: the hook, `FilledIn`, `MoreChoices`, the question, the side-panel control.
- `src/renderer/src/App.tsx`, `styles.css`: the question first; the footer now wraps at 640 px (it overlapped).
- `src/core/handheld.ts`, `src/main/handheld.ts`: the `help=` line in the card's settings.
- `scripts/screenshots.mjs`: answers the question first.
- `docs/maintainers/filling-in.md`: the rules, the parts, every field in the renderer.

**Decisions and why.**
- The gate wraps `ipcMain.handle` once, so a new handler is covered without anyone remembering it.
- Core work does not use the answer; only the card's settings line does. A test fails if another core file uses it.
- `scripts/check-start.mjs` is unchanged: its self-check scans a temp folder directly, not through IPC.

**Not done or not tested.**
- No page uses `<FilledIn>` or `<MoreChoices>` yet. No field is filled in automatically, so "a value changed by typing is kept" and "both ways give the same plan for one real job" are not tested on a real job. The level-free core is checked by a structural test only.
- `filling-in.md` gives the purpose by screen (folder), not per field.
- Screen reader not tested. Keyboard: first button reached with Tab.
- The `help=` line was tested on a fake card, not a real one.
- Refusals are checked by channel name, not by checking that no card file was opened.

**PR text (not opened).** What: question, side-panel setting, main-process gate, shared parts for #349 to #352, `help=` line, field list. Tested: `help-gate`, `help-level`, `help-level-card` and handheld settings tests; gate broken once, three tests failed; `tsc` and `npm run build` pass; real app at 1080 light and 640 dark, screenshots looked at.

**Done when**
| Done when | Status | Evidence |
|---|---|---|
| Nothing touches a card before the answer | Met (IPC); copies run through IPC | `help-gate.test.ts` |
| Someone new can say what each choice does | Not met: needs a person | none |
| Both ways do the same checks, copies, Undo | Partly: no job uses it yet | `help-level.test.ts` |
| Keyboard, screen reader, 640 px, light and dark | Partly: no screen reader | screenshots |

**If this breaks, look at.**
- A card opens with no answer: `installHelpGate` in `src/main/index.ts`, `OPEN_BEFORE_ANSWER` in `src/main/help-level.ts`.
- The question comes back: `help-level.json` in the app's data folder, `readHelpLevelFile`.
- Polling opens a card early: the `answered` ref in `src/renderer/src/App.tsx`.
- The card's `help=` line is lost: `helpLevel` carried in `src/core/handheld.ts`.
