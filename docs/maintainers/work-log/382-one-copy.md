# 382: One game, one copy (duplicates page)

## What it does
- Suggests which copy to keep, with a reason, from facts only: save, whole file, checksum match, chosen region, newer revision.
- Two copies with a save: nothing suggested; the person picks.
- Each copy has a "Keep" choice. The suggestion is preselected with its reason; none otherwise.
- Only ticked copies are set aside. The kept copy can't be ticked. Nothing is ticked until a copy is kept.
- The save line appears only when a ticked copy's save can move next to the kept copy. Both copies with a save: a note, no button.
- Checksum list picker on the page; match shown per copy.
- Search line: last played from the play records, only when the handheld clock agrees; else left out.

## Files
- `src/core/duplicates.ts`: reasons, `ticksFor`, `extrasOf(group, kept)`. `src/core/play.ts`: `lastPlayedFrom`, `lastPlayedByGame`. `src/core/facts-line.ts`.
- `src/main/tools/duplicate-copies.ts`: `saveLines` plans only the ticked copies; `applySet` refuses a list that is not the previewed one.
- Renderer: `useDuplicateCopies.ts`, `useChanges.ts`, `Games.tsx`, `styles.css`. `plays:lastPlayed` (read only): `handheld.ts`, preload.

## Decisions and why
- The kept copy is never ticked. The main process checks the ticked list against the previewed one, so a later list can't widen the move.
- "Both have a save" withholds the suggestion instead of choosing by the next step.

## Not done or not tested
- Running-app check `work/382/picker.mjs` (scratchpad, not in repo). Pictures: `work/382/light1080.png`, `dark640.png`.
- Zip copies are hashed whole. Real device: checklist #305 (not edited).

If this breaks, look at `applySet` (list check), `ticksFor`, `saveLines`, `lastPlayedFrom` (clock check).
## Tests
- `test/set-aside-ticks.test.ts`, `test/set-aside-call.test.ts` (ticked only, undo byte for byte), `test/last-played-line.test.ts`.

## Done when
| Line | Status | Test |
|---|---|---|
| Suggestion with reason; asks without one | Met; picker on the page | "suggests the copy that matches…", picker check |
| Only ticked copies move, in preview and change | Met | "refuses a list that holds the kept copy", "refuses to apply a preview…" |
| Person chooses the kept copy; none preselected | Met | "suggests nothing when both copies have a save", picker check |
| Save line only when a save can move | Met | "plans and moves only the ticked copy…" |
| Last played from the play records, days only with a trusted clock | Met | "shows the day in the search line once…", "shows no day at all…" |
| Undo of set-aside with moved save, byte for byte | Met | "undoes the set-aside and the moved save as one…" |
| Save moves only when the emulator would load it | Core met; real device (#305) | "moves a battery save…" |

If this breaks, look at `planSetAsideWithSaves` (its skipped reasons name the check), `saveFollowFor`, and the step order in `findDuplicates`.
