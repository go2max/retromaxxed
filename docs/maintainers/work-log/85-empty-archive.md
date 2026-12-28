# 85: Free the space (History)

## What it does
On the History tab, a set-aside change can now have its files deleted to free space on the card.
The person picks one change, sees every file and its size, sees what stays and why, is told that
Undo won't work afterwards, and types DELETE. Then only the files that change's record lists are removed.

## Files
- `src/core/changes.ts`: `planFreeSpace` (reads only), `freeSpace` (deletes), and their helpers.
  Also: the states `freeing` and `freed` in the record, a refusal in undo for them, and `freeable` in the list.
- `src/core/types.ts`: `FreePreview`, `FreeOutcome`, `FreeKept`, new reasons in `ChangeFailure`.
- `src/core/ledger.ts`: the `free` action, shown as "Free space".
- `src/main/record.ts`, `src/main/index.ts`, `src/preload/index.ts`: `changes:freePreview` and `changes:free`.
  The window sends the card id, the change id and the typed word. It never sends a path.
- `src/renderer/src/History.tsx`, `useChanges.ts`: the panel, the result, and a repairs reload after freeing.
- `test/free-space.test.ts`: 23 tests. `test/changes.test.ts`: two expectations gained `freeable`.

## Decisions and why
- Only set-aside changes (no `kind`) can be freed. Edits, added files, unpacks, saves and moves are refused.
- The record is written as `freeing` and synced before the first delete, then `freed` after the last.
  A stop in between leaves `freeing`. Finishing it uses the same DELETE step and skips files already gone.
  Undo refuses both `freeing` and `freed`, with the reason.
- Each file is checked again just before its delete (a plain file, not a link, the recorded size).
  The preview judges files the same way. Both checks exist on purpose: a changed file is kept and named.
- Each file is removed with `unlink`, one at a time. Folders are removed with `rmdir` only when empty.
- Anything else in the change's folder (not on the record, or a link) stays and is named.
- A record that lists a save or a game list is refused by the existing parser, so it can't be freed at all.
  That matches the rule that saves never enter a set-aside.
- Older apps don't know `freeing` or `freed`, so they skip those records, as they do for other unknown states.
- Repairs get a "Free space" entry with what was removed and what stayed. The Repairs text is reloaded after
  a free. Undo has the same stale-text issue; that is not changed here.

## Not done or not tested
- Unpack's "guarded archive": no code here keeps one, so nothing is refused for it. Two partitions: not tested.
- Tested on the sample card in the real app (preview, delete, result, Repairs entry). Not tested on a real card.

## If this breaks, look at
- `judgeFree` and `removeOne` in `src/core/changes.ts`: the checks that decide what is deleted.
- `runFree`: the order of the `freeing` write, the deletes, and the `freed` write.
- `test/free-space.test.ts`: the stop-at-each-step and card-removed tests show what an honest stop looks like.
