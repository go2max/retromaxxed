# 354: List of Patches, PS1 disc check and PS1 memory cards

Refs #354. Owner correction (29 December): the PS1 fault on the card is that games open the memory card or CD player menu instead of starting. Saving in PS1 games was never tried on that card, so the save entry is not in the list.

## What it does
- **Disc check** (`src/core/ps1-disc.ts`): says whether a PS1 game will most likely start, end in the console's menu, won't start, or can't be told. Reads the .cue, the first sectors, the ISO 9660 header, SYSTEM.CNF and the program it names, the volume size against the file size, and the header of .chd, .pbp, .zip and .7z files.
- **Card reader** (`src/core/ps1-card.ts`): reads, repairs (check bytes only) and makes PS1 memory cards. Layout from PSX-SPX, Memory Card Data Format.
- **Scan and fixes** (`src/core/ps1-cards.ts`, tool `ps1-cards`): every PS1 game and card on the card, and the fixes that are certain (sheet capitals, empty card for a game with no card, card check bytes).
- **List of Patches** (`data/patches.json`, `src/core/patches-list.ts`, tool `known-problems`): strict reader, "I see an error" search, "What fits this card".

## Files
src/core/ps1-card.ts, ps1-disc.ts, ps1-cards.ts, patches-list.ts; src/main/tools/ps1-cards.ts, known-problems.ts; renderer tools ps1-cards/ and known-problems/; data/patches.json; docs/maintainers/patches.md; tests ps1-card, ps1-disc, ps1-cards, ps1-cards-tool, patches-list, ps1-fixtures.
Changed: src/core/changes.ts, in two places, both narrow: an edit-only rename (no moves) is accepted, and its record reads back with an empty move list. Nothing else in the checks was loosened.

## Decisions
- Only checksum bytes of header and directory frames change. Data frames have no checksum in the reference, so save bytes are never touched.
- Names are matched exactly first, then with other capitals, which the case-sensitive handheld file system would miss.
- A rename that changes only capitals is refused by the app (applyRename refuses it). The app says to rename by hand.
- The existing `patches` tool is about ROM patch files and is not this list. The new ids are `ps1-cards` and `known-problems`.

## Not done or not tested
- Screenshots in the real app (640 and 1080, both themes): not done in this pass.
- Help level (Automatic or Technical, origin/issue-348-help-level): not used. The screens show one way.
- "Why no save": general advice (the save is written when the game is closed properly; autosave_interval exists in the catalogue) is not added there yet.
- PS1 .srm files in psx are treated as cards. Not tested on a real card.
- Shift-JIS titles rely on the runtime's TextDecoder; on a runtime without it the title is "can't be read", not wrong.

## If this breaks, look at…
- Wrong "menu" verdict: src/core/ps1-disc.ts (assessImage, readImage).
- Card reads as damaged: src/core/ps1-card.ts (inspectCard), checks by offset: 4-byte state, size at 4, next-1 at 8, name at 10.
- A fix refused: src/main/tools/ps1-cards.ts (apply), and the rules in src/core/changes.ts (runRename).
