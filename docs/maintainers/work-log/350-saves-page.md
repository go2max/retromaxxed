# 350: Filled-in choices on the Saves tab and the save-convert window
## What it does
- **Use this save in another emulator** (the save-convert window): each save shows the copy's name with its reason, from the save's ending and `data/save-pairs.json`. "Do it for me" shows it filled in with a **Change** button. "Let me decide" shows the two choices, "Copy as …" and "Don't copy this save", with nothing chosen. Preview only appears after a choice.
- **Saves tab**, under an expanded save: "Which copy should stay?". The card's copy (dated by the handheld's clock) and the newest copy kept on this computer are listed with their dates. The app does not call one newer while the handheld clock can't be checked, so it shows both and asks. Buttons: "Keep the copy on the card" and "Put back the copy kept here" (which opens the normal preview).
## Files
- `src/core/save-convert.ts`: `ConvertRow.format`, filled by `formatFor` from `src/core/save-fill.ts`.
- `src/renderer/src/tools/save-convert/tool.tsx`: the choice and Change UI.
- `src/renderer/src/Saves.tsx`: `NewerCopy`, and the per-save choice kept in `SaveList`.
- `test/save-page.test.ts`: new. Newer-copy rules, format, the typed choice, and card rows (right format, damaged file, wrong pair refused).
- `docs/maintainers/filling-in.md`: rows for both screens.
## Decisions
- A GBA save has one pair, so "Copy as" has one name. The real choice in the window is copy or don't copy. Not invented: there is no second target to offer.
- The newer-copy rule runs in the window, not in the main process. The window already has both dates from the listing, and the put-back itself is still checked in the main process through the existing preview. If you want the rule in the main process, move `newerCopy` into `src/main/tools` and return it from a new action.
- The Saves tab choice is kept per save in the list, which is remounted for each card.
## Not done or not tested
- In the real app: both ways, 1080 light, 640 dark (technical), with a copy kept. Not checked in the app: 640 light, the auto "filled" path (rare; a handheld date always asks), changing the game while a choice is open, and switching the way with a window open.
- Undo and the preview are unchanged; their tests pass.
## If this breaks, look at
- The copy's name in the window: `convertRows` in `src/core/save-convert.ts`.
- The "ask" block on the Saves tab: `NewerCopy` in `src/renderer/src/Saves.tsx`, and `newerCopy` in `src/core/save-fill.ts`.
## Pull request text (not opened: branch pushed for review)
What: filled-in copy choice in the save-convert window; "Which copy should stay?" on the Saves tab.
Tested: `test/save-page.test.ts`, `test/save-convert.test.ts`, `test/save-fill.test.ts` (51 tests); a break in the clock rule fails one test; real app run (sample card with a kept copy), screenshots reviewed.
| Done when | Status | Test |
|---|---|---|
| Every field on these pages is on the list in the docs | met (two rows updated) | doc |
| "Let me decide" shows every choice, filled in | met | real-app run |
| Tests: can tell, can't tell, wrong or damaged, changed by the person | met | `save-page.test.ts` |
