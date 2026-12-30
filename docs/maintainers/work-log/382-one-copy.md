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

## Same rules on the handheld (region order removed, language first)
The desktop's rule is now: save, whole file, the language the person chose, the region the person chose, revision, verified. The app's own region order is gone, and two copies with a save get no suggestion. The handheld's awk does the same, and it gets the region and language from `settings.conf` (written by the desktop) or from `duplicates.conf` (chosen on the handheld). Without either, the handheld asks.

Changed expectations (old → new, why):
- `test/duplicate-table.tsv` group `regions` (Super Game USA/Europe/Japan): USA kept → none, group renamed `tie-regions`. Why: region order is gone; only the region the person chose counts.
- `discs2` (Disc Game USA/Europe, Disc 1): USA kept → none (`tie-discs2`). Why: as above.
- `spaces` (Spaced Out USA/Europe): USA kept → none (`tie-spaces`). Why: as above.
- `stock` (001 - Stock Game USA/Europe): USA kept → none (`tie-stock`). Why: as above.
- `codes` (Code Game U/E/JU): U kept → none (`tie-codes`). Why: as above.
- `lang` (Lang Game USA; En,Fr): USA kept → none (`tie-lang`). Why: a language is used only when the person chose one; the region order is gone.
- `the` (Legend, The USA/Europe): USA kept → none (`tie-the`). Why: as above.
- `accent` (Pokémon Blue USA/Europe): USA kept → none (`tie-accent`). Why: as above.
- `punct` (Mega Man X USA/Europe): USA kept → none (`tie-punct`). Why: as above.
- `world` (Order Game Japan/Europe/World): World kept → none (`tie-world`). Why: as above.
- `quotes` (Sonic's "Party" USA/Japan): USA kept → none (`tie-quotes`). Why: as above.
- `save-both` (Two Saves USA with save, Europe with save): USA kept → none (`tie-save-both`). Why: two copies with a save: the app does not choose.
- `test/sample-and-backup.test.ts` Pixel Knight (USA, Japan): USA kept → none. Why: region order is gone.
- Same test, Iron Harbour (USA, Europe / Europe): kept (USA, Europe) → none. Why: as above.
- `test/handheld-duplicates-screen.test.ts` "the copies of one game… USA copy is suggested": suggested with no region chosen → suggested once USA is chosen (the test writes `region=USA`). Why: no default region.
- Same file, "a region chosen first": menu "Region first: default order" → "Region first: no preference". Why: the label names the answer.
- Same file, "a copy with a save is flagged…" (Europe and Japan with saves): Europe kept by region order, USA only offered → split in two: one save (Europe) kept, USA and Japan offered; two saves: no copy kept, nothing offered. Why: two saves are not chosen by the app.
- Same file, "putting away…", "a game put away…", "one per game…": no region chosen → `region=USA` written first. Why: same outcome as before, now with the region the person chose.

Not an expectation change, a fault fixed: `test/card-problems-tool.test.ts` expects "Duplicate games" in the list. It was dropped when every group had no copy to keep (nothing to put away). The check now lists the groups "where the app can't tell which copy to keep", with "Choose which copy to keep". Test: `test/card-problems.test.ts`.

## Decisions and why
- "One per game" on the handheld hides a copy only when the app has a suggestion and the copy has no save (`X` lines). Before, a tie hid all but the first name, which was a guess. Test: `test/handheld-duplicates.test.ts` ("one per game hides nothing…").
- Region and language are written to `settings.conf` only when the computer knows them (the country, the system language). An empty value on the card means "no preference" and is an answer, so the handheld does not ask again.
- A region or language the lists do not have is ignored on both sides (not kept, not written).
- The handheld asks at the start of Find duplicates, one question each, with "No preference" as an answer.

## Not done or not tested
- The handheld has no checksum-list step. On the desktop, a checksum list the person picked can change the copy to keep, so the two can differ when a list is used.
- The desktop's language comes from the system language only; there is no picker for it in the app yet.
- `picker-scan.ts` still calls findDuplicates with no region or language.
- Find a game's letter count counted two `.srm` save files as games in a test card (`S (5)` for three games and two saves). Not changed here; the duplicate index itself leaves saves out.
- Not run on a real handheld (checklist #305).

If this breaks, look at `findDuplicates` (the steps and `bothSaved`) in `src/core/duplicates.ts`, the `better()` and `END` tie logic in `handheld/awk/duplicate-groups.awk`, `dup_answer` and `dup_set_setting` in `handheld/screens/65-find-duplicates.sh`, and `parseFull` / `duplicateLinesToKeep` in `src/core/handheld.ts`.
