# New-user walk: counts, first three fixes (issue 349)

## What it does
Walks four jobs a new person might bring to the app, on the sample card and the practice image only, at the "Do it for me" level: make a games card, my saves are gone, the screen stays black, put the app on the handheld. Counts the presses, the words on each screen and the questions a person must answer. The ideas are in `docs/maintainers/ideas-new-users.md`.

## What changed
- `src/renderer/src/move/StepWrite.tsx`, `styles.css`: step 4 is one column. The card list is first; the Rufus steps are folded below it (open when Rufus is the only way, folded, not removed).
- `src/renderer/src/move/auto-pick.ts`, `StepWrite.tsx`: when exactly one card can take the image, it is chosen and the screen says why. The practice run and the typed ERASE still come first.
- `src/renderer/src/Report.tsx`, `tools/index.tsx`: "Screen stays black?" on the Overview opens the black screen helper. The request is cleared when the person leaves the Tools tab, so coming back does not reopen it.
- `src/renderer/src/format/FormatCardScreen.tsx`: with no card in the reader, says what to do next.
- Tests: `test/new-user-auto-pick.test.ts`, `test/new-user-black-screen-entry.test.ts`, `test/new-user-games-card-no-card.test.ts`.

## Counts (sample card, practice image)
| Job | Before | After |
|---|---|---|
| A games card: stop at the first screen | 2 presses, 42 words, stops: "No card is in the reader" | 2 presses, 74 words (the new line), same stop |
| B saves gone: Saves, History, Backup | 4 presses, 392 / 92 / 372 words, 1 question | unchanged |
| C black screen: Tools tab to helper | 3 presses, Tools list 1,221 words | Overview button: 1 press, helper 143 words, 2 questions |
| D move, step 3 | 564 words | 439 words (Rufus folded) |
| D move, step 4 practice run | 729 words, 4 questions | 605 words, 4 questions |
| D move, step 4 card pick | 1 card to pick, 2 controls | same controls; the card is already chosen when only one fits |

Caveat: the "questions" column counts controls shown, so the auto-chosen card does not lower it. It removes one open question on that screen.

## Decisions and why
- Step 5 already preselects the matching folder and asks for Apply. Left as it was.
- The write safety tick and the typed ERASE stay. They protect a card.

## Not done or not tested
- No real card or handheld. Job A could not be walked past "no card": the sample card and practice image cannot be formatted.
- The "Reached its menu" tick needs a person with a handheld.
- Ideas 5 to 12 in the ideas doc are not built.
- `handheld/` was not touched.
- One picture walk refused the write once ('not checked'), then passed on a second run. Not looked into.

## Pictures (not in the repository)
Step 4 at 1080 light: before and after, and at 640 dark. Kept in `work/349` in the scratchpad.

## If this breaks, look at
`StepWrite.tsx` (`AppWay` auto-pick effect, and the `<details className="move-fold">` in `StepWrite`), `Report.tsx` (`toolRequest`), `tools/index.tsx` (the `request` effect), `FormatCardScreen.tsx` (the empty-reader line).
