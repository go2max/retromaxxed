# Use this save in another emulator (#76)

## What it does
Adds a Tools entry, "Use this save in another emulator". It lists the Game Boy Advance saves on the card, and for a
`.sav` or `.srm` save with a known size it copies the bytes under the other name, beside the old file. The old save stays.
Save states are never offered, with a one-sentence reason. Nothing is converted: the bytes are copied as they are.

## Files
- `data/save-pairs.json`: the only pairs offered. One GBA pair (`.sav` and `.srm`), its allowed sizes, the status
  "Not tried on a handheld", and the two sources that were opened.
- `src/core/save-convert.ts`: lists the rows, plans one copy (preview), applies it.
- `src/main/tools/save-convert.ts`: the window's actions `rows`, `preview`, `apply`. Checks every argument.
- `src/renderer/src/tools/save-convert/tool.tsx` and `tool.css`: the screen.
- `test/save-convert.test.ts`: 16 tests on a fake card.

## Decisions and why
- Only the GBA pair. The gpSP author says the two formats are the same and can be renamed both ways (libretro/gpsp#228).
  The GBATEK page gives the GBA backup sizes. No other pair had a source that was opened, so none is offered.
- A file already at the new name is refused, in any letter case. Nothing is replaced, so no vault copy is needed.
  Replacing with an explicit yes was not built.
- The write goes through `applySaves`, so History can undo it. Apply re-reads the source and checks it against the
  preview, and checks the new name is still free, before it writes.
- A save with more than one file, a compressed file, or any size outside the list is left alone, with the reason.
- The screen shows names and a key only. No paths go to the window.

## Not done or not tested
- Not tried on a handheld. Whether the game loads with the same progress in gpSP or mGBA is not known.
- Other pairs (Game Boy, GBC, NES, SNES, PS1 cards) are not added: no source was opened for them yet.
- Not tested: 10,000 games, two-partition undo through the screen, the window's Preview and Make-the-copy buttons
  (the core is tested, the screen was only looked at with a list).

## If this breaks, look at
- `convertOptionsOf` in `src/core/save-convert.ts`: the reasons and the size check.
- `planConvert` and `applyConvert`: the name-taken check (`nameTaken`) and the source check.
- `data/save-pairs.json`: a wrong size or source link is a data change, not a code change.
