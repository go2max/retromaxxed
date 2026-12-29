# 116 Safe eject: check the files after a card comes back

## What it does
- When a card this computer ejected comes back, the app compares the files written by its last finished change with the hashes the change's record already holds.
- Reads only. Never runs while a job runs. Stops after 8 seconds; unreached files are "couldn't check".
- It says something only when a file is missing or different, and names it. "Couldn't check" is said apart from "different".
- A file changed after the eject (newer time) is not an error. The notice says it was most likely changed on purpose.

## Files
- `src/core/after-eject.ts`: the check and the eject mark (in the app's data folder, keyed by card sizes).
- `src/core/after-eject-words.ts`: the notice words (no Node imports).
- `src/core/changes.ts`: `readChanges` shares `scanRecords`; new `lastFinishedChange`.
- `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/Report.tsx`: mark, handler, notice.
- `test/after-eject.test.ts`: 20 cases, temp card folders.

## Decisions
- "Last finished change" is the newest "done" record. Set-aside moves keep no hash, so nothing is compared for them (a known gap).
- Size is compared before hashing. The eject time splits "changed by the app" from "changed after" (2 s margin).
- Skipped runs keep their mark, so the check runs on the next look.

## Not done or not tested
- Not tested on a real card, a real eject, Windows or macOS. That is for the checklist #305.
- Runs when the card's page opens after the eject, not when the card is plugged in.
- Not built: keeping the computer awake during writes; flash-interrupted marker; a computer-side journal.
- No screenshot of the notice (no display in this run).

## If this breaks, look at
- `judge` in `src/core/after-eject.ts` (each file's state); `lastFinishedChange` in `src/core/changes.ts`.
## Done when (for the review; this replaces the pull request text)
| Line | Status | Test or evidence |
|---|---|---|
| Pulled during a copy: each file old or new, or flagged on reconnect | Partly. Existing temp-name writes and the History "stopped partway" flag. Not tested with a real pull | test/change-recovery.test.ts "is reported by the Overview check" (real device: #305) |
| A different card is never recovered with another card's record | Met (existing), and the new check reads only the card's own record | change-recovery "a different card with the same record…"; after-eject "a different card with no history…" |
| After "safe to remove", written files present and match | Met for the next time the card's page opens after eject, not at the moment of eject | after-eject "reports nothing to say when every file matches", and the missing / different / changed-after / couldn't-check cases |
| Eject fails because in use: says so, not safe | Met (existing) | test/eject.test.ts "says in-use…" (macOS, Linux, Windows) |
| Automated tests simulate interruption at several steps | Partly: one stop point (after the move) | change-recovery "is reported by the Overview check" |

Checks run: tsc clean; build ok; 41 test files that import changes.ts (902 passed, 2 skipped, both already skipped); test/after-eject.test.ts 3 times; one break of the hash comparison made 4 tests fail, then restored.
Real-device lines for #305: pulling a real card during a copy; eject on each system with a card in use; the computer staying awake during long writes (not built).
