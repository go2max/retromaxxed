# Ideas to make the app easier for people new to SD cards

Issue 349. Measured on the sample card and the practice image, at the "Do it for me" level, from the first screen.

- **Clicks**: presses on the app's own controls to reach the end of the walk.
- **Words**: words on the screen the person is looking at (the main panel's text).
- **Decisions**: questions the person must answer on that screen (each group of radio buttons, each tick box, each text box).
- A "stop" is a place where the walk could not go on, and what a beginner would not know to press.

## Counts before any change

| Job | Screen | Words | Decisions | Clicks to get there | Notes |
|---|---|---|---|---|---|
| A. Make a games card | Overview | 230 | 0 | 1 | "Make a games card" button is there |
| A. Make a games card | Choose the card | 42 | 0 | 2 | **Stop.** "No card is in the reader." Nothing says what to press next. The practice image can't be used here |
| B. My saves are gone | Saves tab | 392 | 1 | 2 | Only the copy setting is a question |
| B. My saves are gone | History | 92 | 0 | 3 | Undo is one press away |
| B. My saves are gone | Backup | 372 | 0 | 4 | Long text for a "where are my saves" question |
| C. Screen stays black | Tools tab | 1,221 | 0 | 2 | The black screen helper is in a list of about 20 tools |
| C. Screen stays black | Black screen helper | 1,237 | 0 | 3 | Its two questions are not counted here |
| D. Put the app on the handheld | Move: step 2 chosen | 173 | 0 | 4 | |
| D. Put the app on the handheld | Step 3, practice image | 255 | 2 | 5 | "Not checked" tick, Next |
| D. Put the app on the handheld | Step 4, allow writing | 563 | 2 | 7 | Safety tick: kept |
| D. Put the app on the handheld | Step 4, practice run | 729 | 4 | 9 | Card pick, practice run, ERASE, Write (the ERASE is kept) |
| D. Put the app on the handheld | Step 5, folder | 252 | 1 | 9 | The matching folder is already picked; the person confirms it. Kept on purpose |
| D. Put the app on the handheld | Step 6, started | 287 | 1 | 10 | "Reached its menu" tick: needs a person with the handheld |
| D. Put the app on the handheld | Step 7, ready | 218 | 0 | 10 | |

Job D ends at step 7 in `work/349/walk349counts.mjs`. Job A stops at its first screen with no card.

## Ideas, ranked by decisions saved

| # | Idea | Saves | File it touches | Status |
|---|---|---|---|---|
| 1 | When exactly one card can take the image, choose it and say why. The person can pick another | 1 decision in D | `src/renderer/src/move/StepWrite.tsx`, `src/renderer/src/move/auto-pick.ts` | Built |
| 2 | "Screen stays black?" button on the Overview that opens the black screen helper | 2 clicks and 1,200 words of list in C | `src/renderer/src/Report.tsx`, `src/renderer/src/tools/index.tsx` | Built |
| 3 | Say what to do when no card is in the reader in "Make a games card" (put the card in; the handheld's card is not needed) | Stops a dead end in A | `src/renderer/src/format/FormatCardScreen.tsx` | Built |
| 4 | Show the folder that matches the old screen as chosen, with Apply as the only press | 0 (already done) | `src/renderer/src/move/StepHandheld.tsx` | Already in place |
| 5 | Put a "Lost saves?" link on the Saves tab that goes to History | 1 click in B | `src/renderer/src/Saves.tsx` | Not built: small gain |
| 6 | Make the Tools tab show the problem tools first ("Screen stays black", "Saves are gone") | Scanning 1,221 words in C | `src/renderer/src/tools/index.tsx` | Not built: needs a list of problems from the owner |
| 7 | Shorter Backup tab text for a person who only wants their saves back | Reading in B (372 words) | `src/renderer/src/Backup.tsx` | Not built: the wording needs review |
| 8 | Fold the Handheld tab into "Recommended" and "More" | Up to 41 decisions on one tab | `src/renderer/src/handheld/HandheldTab.tsx` | Not built: `handheld/` is left alone for other work |
| 9 | Ask for the "Reached its menu" tick only after the folder is applied (it already is) | 0 | `src/renderer/src/move/StepStartGames.tsx` | Already in place |
| 10 | Put the practice image choice above the card pick, so the practice run is one step | 1 decision in D | `src/renderer/src/move/StepWrite.tsx` | Not built: order change needs a walk |
| 11 | Put the "Not checked" tick next to Next, not in its own step | 1 decision in D | `src/renderer/src/move/StepWrite.tsx` | Not built: it is a check of the old card, keep as is |
| 12 | Shorter first-screen text on the start page (173 words for two buttons) | Reading only | `src/renderer/src/App.tsx` | Not built: the start page has a settled wording |

Kept on purpose, not ideas: the write safety tick (step 4), the typed ERASE (step 4), and "I've reached its menu" (step 6). Each one protects a card or needs a person with the handheld.

## After the built ideas

See `docs/maintainers/work-log/349-new-user-walk.md` for the counts after the change.
