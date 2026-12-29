# Issue 212: The practice run covers the two-card choice

- Branch: `issue-212-practice-two` (based on `issue-26-skip-finish`, which holds the games-card work of #212)
- Files: `src/main/move.ts` (practice world: a fourth fake drive, a second empty games card), `src/core/games-card.ts` (known non-exFAT format refused before the "can't open" check), `test/move-practice-two-cards.test.ts` (new, 6 tests), `test/games-card.test.ts` (one test added)

## What it does
The practice run now has two empty fake games cards, so the whole two-card route can be practised: the person sees two cards in the games list and picks one. The fake cards are "Practice card" (old files, 16 GB), "Practice small card" (2 GB, too small), "Practice games card" (8 GB, exFAT) and "Practice second games card" (4 GB, exFAT). The old card is the sample card. Nothing touches a real disk.

## Decisions and why
- The second games card has a different size from the first. Two cards of the same shape would be "ambiguous" and the saved choice could not be found again.
- The new system card in practice is still "Practice card", as before, so the one-card route is the same as it was.
- A card whose format is known and not exFAT (for example FAT32) is now refused for its format even when its partition is not open here. Before, the reason was "can't be opened", which did not say why it was refused.

## Not done or not tested
- Real-app run (xvfb, Electron): steps 1 to 7 on the two-card route, copy finished, and the one-card route to the "ready" state. Screenshots in `/tmp/claude-0/s/511726110536/scratchpad/work/212/` (`two-*-1080-light.png`, `two-*-640-dark.png`, `one-*`).
- Not driven in the app: stopping halfway and going on. The engine tests cover it (`test/bring-over.test.ts`, the games-mode stop and resume tests).
- Step 1 was skipped in the run; the games come from the old card in step 7.
- Windows and macOS not run here. Some tests in `test/games-card.test.ts` and `test/bring-over.test.ts` are skipped on Linux by design.
- Real handheld: not tried. Items for the handheld go on #305, not edited here.

## Done when (for the PR text)
| Line | Status | Test or evidence |
|---|---|---|
| Games and saves arrive on an empty exFAT card, every file checked | Met (engine tests); real-app copy of 232 files to the second practice card | `test/games-card.test.ts`, `test/bring-over.test.ts`; screenshot `two-7-done` |
| Old card, system card, non-exFAT card, computer drive each refused with a reason, nothing written | Met | `test/move-practice-two-cards.test.ts` ("refuses the old card", "a real disk id is not found"); `test/games-card.test.ts` (format tests) |
| A card already holding games keeps every file | Met by existing engine tests | `test/bring-over.test.ts` |
| Stopping halfway and starting again copies nothing twice | Met by engine tests; not driven in the app | `test/bring-over.test.ts` (stop and resume) |
| Single card works as before | Met | `test/move-practice-two-cards.test.ts` ("one card as before"); real-app one-card run |
| Practice run covers the two-card choice | Met | `test/move-practice-two-cards.test.ts`; real-app two-card run |

## If this breaks, look at…
- The practice list does not show two games cards: `getPractice` and `practiceIds` in `src/main/move.ts`.
- A real card is listed in practice: `cardSet` in `src/main/move.ts`, then `test/move-practice-two-cards.test.ts`.
- A games card refused with the wrong reason: `gamesCardVerdict` in `src/core/games-card.ts`.
