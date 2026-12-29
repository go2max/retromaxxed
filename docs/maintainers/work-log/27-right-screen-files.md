# 27: Screen files after a new card is written

## What it does
Step 5 ("Choose your handheld") now has two sources for the screen files on a new card:
1. The new system's own folder for the board (as before, `dtb/<group>/<board>`).
2. The person's own backup of the old card's start-up files, when the new system has no folder for the board, or when the person asks for it.

Both are shown with a preview. One Undo in History gives back the exact original files.

## Files
- `src/core/changes.ts`: new record kind `model`, with `snapshotModelFiles` (copies each top-level file before, writes the change as running) and `finishModelFiles` (records the state after; drops the change if nothing changed). Undo reuses the start-up files undo.
- `src/main/move.ts`: `move:model-apply` takes a snapshot before applying and finishes it after. New `move:backups`, `move:backup-plan`, `move:backup-apply` (ids and listed names only).
- `src/core/boot-restore.ts`: "same board" also checks the screen key of same-named screen files, so two boards with one file name are caught.
- `src/renderer/src/move/StepBackup.tsx` (new), `StepHandheld.tsx`, `useMove.ts`, `preload/index.ts`.
- Tests: `test/model-undo.test.ts` (8 tests).

## Decisions
- One change kind, `model`, that reuses the start-up files record and undo. Changes "moved aside" files too, so the originals are copied into the record.
- `rk3326-studio-original*` folders are never deleted or read by undo.
- Practice mode uses the practice backup folder, not the person's real one.
- The backup panel reuses `planBootRestore` and `applyBootRestore` unchanged, so the warnings are the same as #311.

## Not done or not tested
- Not tested on a real handheld (boot and screen): see the device checklist #305.
- "Card pulled halfway" is a simulated write failure, not a real card removal.
- Full partition: the existing free-space check in `applyModel` is not given a new test.
- The model apply through the window was not clicked in the real-app run. The backup path was.
- Same-board check uses names plus screen key only. Two screen files with the same key and different panel timing are not told apart.

## Real-app run (practice mode, Electron under xvfb)
Light at 1080px and dark at 640px. Steps 5 folder list, backup list, backup preview with the warning and the confirm box, and the outcome after Put back. No page errors.

## Done when
| Line | Result | Test or check |
|---|---|---|
| Test handheld boots with a working screen | Needs a real device, #305 | not here |
| Preview lists every file that changes | Met for backup (real-app preview) and model plan | StepBackup preview; models.test.ts plan |
| Undo restores the image's original DTB files | Met | model-undo: "undo after choosing Board A", "two folders in a row" |
| No suitable files: nothing changed, manual steps | Met for the check; manual steps shown | model-undo: "I don't know" |
| Backup from another board not applied without warning | Met | model-undo: "not applied without a second confirm" |

Breaking the copy-before step made 5 of these tests fail. Restored, all pass.

## If this breaks, look at
`snapshotModelFiles` and `finishModelFiles` in `src/core/changes.ts`. If a change shows as nothing to undo, check that the copies exist under `.rk3326-studio/boot-before/<id>/`. If the backup list is empty in practice, check `getPractice().vault` in `src/main/move.ts`.
