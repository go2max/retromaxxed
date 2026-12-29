# Issue 71: Black screen helper, restore a replaced file

- Builds on PR #187 and the finish in `71-black-screen-finish.md`. Uses the start-up restore from PR #311.
- Files: `src/core/black-screen.ts`, `test/black-screen.test.ts`, `test/boot-restore.test.ts`.

## What changed
- **Restore step now points at a real action.** The wizard's restore step used to say to copy the file by hand, because no restore existed. PR #311 added "Put start-up files back" on the Backup tab (preview, checksum check, one Undo). The step now says so: "On the Backup tab, put back <files> from your backup of <date>", and says the file on the card is kept so Undo can put it back.
- **No new writer.** Nothing new was written to the card. The existing `applyBootFiles` in `changes.ts` already copies each replaced file first and records it in History.
- **Test named for the line.** `Every replaced file can be restored` (in `test/boot-restore.test.ts`) replaces two start-up files, applies, checks the new bytes, runs Undo, and compares both the bytes and the whole BOOT folder with the start.

## Decisions and why
- Did not build a second restore. The #311 action already meets the line for start-up files, so the only gap was the wizard's wording.
- Step text no longer says "by hand" or the `.old` rename. The app keeps the file itself, so the rename advice was wrong.

## Not done or not tested
- Done when line 1 (wrong panel detected, then picture on the handheld) needs a real device. Not run here. Tracked on #305, not edited.
- Only the step wording changed on screen. No screenshot was taken for this change.
- Windows and symbolic links for this restore are covered by #311's own notes, not re-tested here.

## If this breaks, look at…
- Wizard restore wording: `restoreStep` in `src/core/black-screen.ts`.
- Undo of the restore: `planBootRestore` and `applyBootRestore` in `src/core/boot-restore.ts`, and `applyBootFiles` in `src/core/changes.ts`.
- Run `test/boot-restore.test.ts` (test "Every replaced file can be restored").
