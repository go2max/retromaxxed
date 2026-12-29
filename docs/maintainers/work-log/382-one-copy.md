# 382: One game, one copy (core rules)

## What it does
- Suggests which copy to keep, with a reason. Only facts count: a save, a whole file, a checksum list match, the region the person chose, a newer revision.
- No reason that tells copies apart: nothing is suggested, and the app asks.
- A save of a set-aside copy can be renamed next to the kept copy, only when the emulator most likely finds it there.
- Facts for each copy in a search: console, revision, save, last-played date (only when trusted).

## Files
- `src/core/duplicates.ts`: reasons (checksum step added, default region order removed), `copyFacts`.
- `src/core/copy-list-match.ts` (new): CRC, MD5, SHA-1 of a copy against the list. Only copies whose size an entry has are read.
- `src/core/copy-save-check.ts` (new): `saveFollowFor`, the one "would the emulator load it there" check. #383 may replace it.
- `src/core/duplicate-content.ts`: `candidatesOnCard`, shared with the checksum check.
- `src/core/changes.ts`: `planSetAsideWithSaves`, a `save-move` kind with its own checks, undo checks. Set-aside and save move share one change group, so one Undo reverts both.

## Decisions and why
- The built-in region order is gone: it ranked regions the person never chose. Ties now ask. Space Saver fixtures use a newer revision as the reason.
- Save move is its own kind: the move kind refuses save files, and that check stays.

## Not done or not tested
- Screens: no list picker, save-move choice or search facts yet. The core is ready.
- Zip copies are hashed whole, so a list entry for the file inside a zip does not match.
- "Found by the game's name" is most likely for gb, gbc, gba, nes, snes. Not tried on a handheld.

Real device (checklist #305, not edited here): rename a save, start the game, check it loads.

If this breaks, look at `planSetAsideWithSaves` (its skipped reasons name the check), `saveFollowFor`, and the step order in `findDuplicates`.
## Tests (`test/one-copy.test.ts`)
Reasons; facts and trusted dates; checksum match on real files; save rule; save move with preview, apply and group undo, byte for byte; 10,000 games (loose bound).
Ran: tsc; 22 suites, 451 tests. A break of the kept-save guard was caught.

## Done when
| Line | Status | Test |
|---|---|---|
| Suggestion with reason; asks without one | Core met; no list picker yet | "suggests the copy that matches the checksum list…", "asks when no reason…" |
| Save moves only when the emulator would load it; both saves: nothing chosen | Core met; real device (#305) | "moves a battery save…", "leaves the save alone when the kept copy already has one" |
| Previewed, nothing deleted, one Undo | Core met; no screen | "previews, applies and undoes…byte for byte" |
| Search shows console, version, save, date; untrusted hidden | Core met; search screen not changed | "shows console, revision, save and a trusted last-played date" |
| 10,000 games quick | Core checked | "10,000 games" |
