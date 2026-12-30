# Hunt 3: saves — read failures, newer files, shrunk saves

## What it does
Four fixes, one commit each, all in the saves area:
1. A copy-choice file (keep a copy on/off per card) that can't be read for a reason other than "missing"
   (locked, busy, I/O) is no longer taken as "no choices" and written over. The page says it couldn't be read.
2. A copy-choice file written by a newer app is no longer moved aside or overwritten by an older one. The page says
   "changed by a newer version of the app" and offers no change.
3. The saves list (vault index) that can't be read is no longer moved aside as damaged. The run stops with a plain message.
4. The card's kind choices file: same as 1; a kind can't be saved over an unreadable file.
5. A handheld save that legitimately shrank (under half of the last copy) is kept as a new copy marked smaller,
   instead of being skipped. Copies are never removed on the handheld side, so the bigger copy stays.

## Files
- src/core/save-keep-choice.ts, src/main/saves.ts, src/renderer/src/KeepSavesAsk.tsx (1, 2)
- src/core/save-vault.ts (3)
- src/main/card-kinds.ts (4)
- src/core/handheld-wifi-saves.ts, src/core/wifi-copies.ts (5)
- Tests: test/save-keep-newer.test.ts, test/save-vault-unreadable.test.ts, test/card-kinds-unreadable.test.ts,
  test/handheld-wifi-saves.test.ts (updated for 5).

## Decisions
- Refuse, don't merge: a newer file or an unreadable file is never rewritten.
- Only a missing file counts as "none". Any other read error counts as "couldn't be read".
- For 5, the marked copy is a new version with `smaller: true`. Restore lists it like any copy; the window does not yet show the mark (not built).

## Not done or tested
- Windows locks were simulated with an injected EBUSY (vault test) and a directory in place of the file (choice tests).
- The card's kind choices still read a failed file as "no choices" when showing them (only saving was fixed).
- If undoing a failed two-step rename also fails, the card can be left with the temporary name `.rk3326-tmp`; the window
  says only "failed". Suspicion, not built.
- Sharing a save: multi-file saves in sub-folders are stored by file name only. Two files with the same name in
  different folders would collide. Suspicion, not tested.
- Not covered in depth: save states beyond the conversion refusal, PS1 card repair write path, save place and repair.

## If this breaks, look at
src/core/save-keep-choice.ts (`readText`, `isNewer`), src/core/save-vault.ts (`readJsonFile`, `loadIndex`),
src/core/handheld-wifi-saves.ts (`copyOne`).

## Second round
- Same-named files in a shared PSP save: ruled out. Test `save-share-same-names.test.ts` round-trips both files
  through share and add, with full folder paths. Non-PSP saves cannot hold two same-named files (the group is the folder).
- Two-step rename (ps1-cards tool) whose undo also fails: PROVEN BY READING ONLY, NOT BUILT. The card is left with
  `<name>.rk3326-tmp` and the window says only "failed". Fix needs a "found at next look, Put it back" line: bigger than 40 lines.
- Card-kind display: fixed. An unreadable choices file now shows the note "couldn't be read right now".
  Remaining: the `cards:kinds` list still treats it as no choice.
- "much smaller" mark: now shown as a short word beside the Wi-Fi copy in the Saves tab (not browser-tested).
- PS1 card repair: ruled out. `ps1-card-repair-15.test.ts`: 15 saves, two check bytes wrong; only those two bytes change.
- Bringing saves to a card that has one: ruled out by reading. Bring-over leaves a different file alone and reports it
  (test in bring-over.test.ts). Restore keeps the card's copy first and needs a preview.
- Same game on two cards: ruled out by reading. Each card has its own vault; share test covers the other card.

## Third round: the half-renamed memory card
- The PS1 tool's look names a "<name>.mcr|.mcd|.srm.rk3326-tmp" that is a valid card, first on the page: "A memory card
  was left half renamed: ...". "Put it back" renames it to its real name through changes.ts (Undo in History), only when
  that name is free. When the name is taken: both are shown and nothing changes.
- A failed rename says the sentence instead of "failed". A rename whose way back also fails leaves the leftover and says so.
- Found on the way: the leftover sweep (mac-leftovers.ts) would have removed such a card after an hour. Now it never does.
- Not checked by a test: the whole-card backup. Read only: the backup has no name rule that skips the file.
- Tests: test/ps1-half-renamed.test.ts (injected failures at the change boundary for both steps and the way back).
