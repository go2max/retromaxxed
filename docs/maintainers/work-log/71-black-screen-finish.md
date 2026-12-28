# Issue 71: Black screen helper, finish (read only)

- Builds on PR #187 (`71-black-screen-helper.md`). This adds what was missing from its "Done when" list.
- Files: `src/core/black-screen.ts`, `src/renderer/src/tools/black-screen/tool.tsx`, `black-screen.css`, `src/renderer/src/tools/index.tsx` (one prop), `test/black-screen.test.ts`.

## What changed
- **Healthy card.** When every start-up file in use matches the owner's latest complete backup, and the symptom and recent change don't point at the card, the result says "Nothing looks wrong here." It still says the card cannot show that the screen fits.
- **Changed file wording.** "This file is different from your backup of <date>: <name>."
- **Restore is by hand.** The step names the file, the backup date and the `.old` rename. It points at the Backup tab. It no longer points at the Hardware tab, which cannot put back one file.
- **Help bundle.** When nothing fits (complete, unknown screen, start-up file not read), a "Make a help bundle" button opens the help bundle tool. `openTool` is one new optional prop on the tool screen.

## Decisions and why
- **No writer.** `changes.ts` only moves files on games partitions, and has no undo for the start-up partition. `models.ts` (Move to a new system) writes a whole handheld model, only to a new card, and keeps its own originals folder outside History. Neither fits "put back one file with undo", so none was built.
- **Healthy only with a backup match.** Without a backup the card is "complete", never "healthy", because the card cannot tell us the screen fits.
- **A matching backup after a new image or copied files is not healthy.**

## Not done or not tested
- Restoring a file from the app: not built (see above). Needs a card writer with History undo.
- "Wrong panel fixed, picture shows on the handheld": needs a real handheld. Not tested.
- Full test suite: left to GitHub. Screenshots: sample card, light 1080 and dark 640, with a result on screen.

## If this breaks, look at…
- Result wording and causes: `src/core/black-screen.ts` (`diagnose`, `completeResult`, `restoreStep`).
- Run `test/black-screen.test.ts`. The healthy gate is `sameAsBackup && !suspicious`.
