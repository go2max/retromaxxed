# 146 Game File Verifier: rename preview

## What it does
Adds a preview of renaming one game to the name the checksum list gives. It works out every file that
would move (the game, its saves and savestates, its art and videos under media folders), every text edit
(the gamelist.xml path and picture/video tags, and .m3u lines that name the file), and the reasons for
refusing. It writes nothing. The window and the apply step are not built.

## Files
- `src/core/rename-plan.ts`: the pure preview (`planRename`, `stemRefusal`).
- `test/rename-plan.test.ts`: 20 tests, including refusals, a 10,000-game folder and "input not changed".
- The verifier (`src/core/game-verify.ts`, `src/core/checksum-lists.ts`) is unchanged.

## Decisions and why
- Only a whole-file match may rename. Header-skipped and zip-record matches are refused.
- Names are checked against FAT/exFAT rules, reserved device names, length 200, and & and ' (gamelist XML).
- Capital-only changes are refused, both to other files and to the game's own name, because FAT cannot tell them apart.
- Any collision with a planned destination refuses the whole rename, so nothing is overwritten.
- Multi-file games: a .cue or .gdi that names the file refuses the rename. .cue, .gdi and .m3u sheets are not renamed.
- Saves: same stem with a kind from data/save-types.json. A non-save file with the same stem refuses.
- Art and videos are matched by stem under images, videos, media, manuals and downloaded_images only. No other layout is guessed.
- PSP saves in psp/ppsspp/PSP/SAVEDATA and ArkOS layouts are not handled (they are not beside the game).

## Not done
- Apply: moves and text edits must sit in ONE change record with ONE Undo. changes.ts has separate
  "move" and "edit" record kinds, and no combined kind. Adding one is the next step, with a test that
  stops after each step.
- No tool, window or check of the card (checkDrive, listing) is wired to the preview yet.
- Not tested on a real card, a real save loading, or Windows-created names.

## If this breaks, look at
- planRename in src/core/rename-plan.ts: the refusal order (arcade, match kind, name, sheets, collisions, gamelist).
- scanGameList in src/core/gamelist-edit.ts, which supplies the gamelist entry spans.
