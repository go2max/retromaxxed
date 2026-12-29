# 48: History groups

**What it does.** Records made by one job can now be grouped. The join-and-shrink tool ("Joined and shrunk <game>") writes its three records as one group. History shows a complete group as one entry with its title and one Undo. The parts are folded inside, in the order they were made. An undo of the group puts back every part.

**Files.** `src/core/changes.ts` (group tag, strict read, `undoGroup`, read-only `checkUndoable`), `src/core/types.ts`, `src/main/record.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/History.tsx`, `src/renderer/src/useChanges.ts`, `src/main/tools/disc-playlists.ts`, `test/history-groups.test.ts`.

**Decisions and why.**
- The tag is checked strictly when the card is read. A damaged tag, a wrong count, a repeated part, or a missing part drops the tag, so those records are shown as single records. Nothing is hidden.
- Only the join's record kinds can carry a tag: text edits, unpacked files, and set-asides. Other kinds ignore a tag.
- Undo of a group checks every part first, read only, with the same checks each part's own undo makes. If any part can't be put back, nothing is touched and each reason is listed in plain words.
- Then the parts are undone newest first, each through the existing undo.
- A stopped group undo leaves some parts undone and some not. On the next read, the parts still in place are marked interrupted, so the existing interrupted handling offers to finish.
- Shrink-only (no join) is not grouped, so it behaves as before.
- Group parts can't be freed on their own, so the group's Undo always stays possible.

**Not done or not tested.**
- A real card pull was not tested. The "stopped part way" cases are simulated by editing the record states and undoing single parts.
- A real pull during the set-aside step was simulated: the last record left as "running", and a last record never written.
- No real handheld. The game starting after a join is still in #305.
- The 1080px light and 640px dark screenshots were taken on the sample card, with a group made by the core and undone in the app.

**Tests.** `test/history-groups.test.ts` (11 tests): group shown as one entry; whole group undone byte for byte; one part changed since; a record missing; damaged tag; wrong count and repeated part; second change on top; stop after each undo step, then finished; stop while setting aside; a record without a group unchanged. Breaking the check-first rule made two tests fail; restored, all pass. Existing change-related tests pass.

**If this breaks, look at.**
- `applyGroups` and `completeGroup` in `src/core/changes.ts`: which records are shown as a group.
- `runUndoGroup` and `checkUndoable`: the check-first step.
- `GroupRow` in `History.tsx`: the entry, its folded parts and its one Undo.
