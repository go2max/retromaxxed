# 304: Is it complete? (step 1 of the owner's wish)

**What it does.** Says whether a game file is whole, from its own header or record, without an emulator. Verdicts: complete, incomplete (certain, with the share that is there), looks damaged, can't tell. Used when games are added to a card (the importer refuses incomplete files, before any copy) and on the check-up page ("Check that my games are complete", then "Put aside the incomplete ones" with one Undo).

**Files.**
- `src/core/game-complete.ts`: one check per kind: zip (end record, file list, CRC in full mode), 7z (start header CRC, file list), .cue (named files in a complete folder), ISO 9660 and PS1/PSP discs (volume size, needed data), CHD v5, CSO, PBP, NES / NES 2.0, Game Boy, Mega Drive, SNES, N64, GBA.
- `src/core/game-complete-card.ts`: every game on a card, up to 10,000, with progress and Stop.
- `src/core/ps1-disc.ts`: `readImage` also reports where the needed data ends (`neededEnd`).
- `src/core/game-import.ts`, `src/main/tools/game-importer.ts`: the check runs on pick; incomplete files are refused with the reason.
- `src/main/tools/check-up.ts`: actions `completeCheck`, `completePreview`, `completeApply`, `completeUndo`. Put-aside uses `planArchive` and `applyPlan` from `changes.ts`, so History can undo it.
- `src/renderer/src/tools/check-up/CompleteGames.tsx`: the list and the buttons.

**Decisions.**
- Only certain signs make "incomplete": the header says more data than the file has, and the missing end is not a run of one padding byte (a trimmed copy). Otherwise "can't tell".
- A file that doesn't start like its kind is "looks damaged", not "incomplete". Translations and changed copies can fail a checksum; they are never "incomplete".
- A missing read is "can't tell", never "complete".
- Ports are never set aside; an incomplete port is marked "install it again". No port has a check yet.
- Zip uses quick mode (end record and file list). Full (CRC) mode exists in code, not on a screen.
- "Do it for me" ticks the incomplete games; "Let me decide" ticks none.
- A .cue on import is "can't tell": its files are not picked together. A .bin is checked as an ISO on import.

**Format facts from memory.** The offsets for CHD v5, CSO, PBP, 7z, NES 2.0, Game Boy, Mega Drive, SNES and GBA were written from the public format notes, not re-checked online for this change. Check them against the sources listed at the top of `game-complete.ts` before relying on an "incomplete" verdict for CHD or CSO.

**Not done or not tested.**
- No real games were used. The app ran on the sample card copy with made-up games: check, preview, Yes, Undo (both ways, light 1080, dark 640). Not run on a real card.
- Port check; full (CRC) button; .cue check with its files.

**Tests.** `test/game-complete.test.ts` (each kind: whole, cut, trimmed, padded, hostile), `test/game-import-complete.test.ts`, `test/game-complete-card.test.ts` (stop, progress, 10,000 games), `test/game-complete-aside.test.ts` (set aside, saves kept, Undo gives identical files). A deliberate break of the padding rule made three tests fail; the rule was restored.

**Done when (issue #304, step 1).**
| Line | State |
|---|---|
| Is it complete: archive, disc, cartridge checks | Met for the kinds listed above (not Windows-tested) |
| Runs before a game goes to a card | Met (importer) |
| On request for a whole card | Met (check-up page) |
| Incomplete: never copied to a card | Met |
| On a card: offered for removal with Undo; saves kept | Met |
| Port that isn't complete points to installing it again | Met in code; no port check exists yet |

**If this breaks, look at.** `checkComplete` (`src/core/game-complete.ts`), `completeFor` (`src/main/tools/game-importer.ts`), `checkCardGames` (`src/core/game-complete-card.ts`), the `complete*` actions (`src/main/tools/check-up.ts`).
