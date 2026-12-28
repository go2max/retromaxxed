# 42: Add games from this computer ("Choose files")

## What it does
Copies game files the owner already has from the computer into the right console folder on the card.
The person picks files with "Choose files". The app shows a preview (where each file goes, sizes, free space),
asks for a console only when a file type fits more than one, then copies. Copies can be undone in History.

## Files
- `src/core/game-import.ts`: the planner. Pure: decides ready, needs-choice or refused for each file. Also CRC-32 and
  the sheet readers (.cue, .gdi, .m3u).
- `src/main/tools/game-importer.ts`: the tool. Holds computer paths; the window gets only names, sizes and reasons.
- `src/renderer/src/tools/game-importer/tool.tsx`: the screen.
- `src/core/ledger.ts`: adds the `import` action label.
- `test/game-import.test.ts`: 27 tests, including copy, undo, a 300 MB cut-off, card removed, and a bad CRC.

## Decisions
- Copies go through `applyStreamedFiles` in `changes.ts`, which already streams, reads back, and removes partial files.
- Each file is read once when picked (CRC and size). Reading is outside the card's busy flag.
- The copy is refused if a fresh plan on the card differs from the preview (signature of names, status and paths).
- Sets (.cue with tracks, .gdi, .m3u) go together or not at all. A missing track is named.
- Name clashes are refused, never replaced. "Replace" is not built.
- Refused: links, BIOS files (via `fileRefusal`), protected folders, bad names, FAT32 files of 4 GB or more,
  types no console uses, not enough space (64 MB kept free).

## Not done
- Drag and drop. The window can't send paths safely, so only "Choose files" works.
- Folders. The picker takes files only.
- Looking inside .zip, .chd or .iso files to work out the console. The person always chooses.
- A sheet that can't be read refuses only itself; its track files are not linked to it.
- The duplicate check by content (same game, another region).
- Two-partition cards: the person chooses, but this is not tested on a real card.
- No test of the tool wiring itself, no screenshot of the screen, and no test on a real SD card.

## If this breaks, look at
- Refusals that look wrong: `planImport` in `src/core/game-import.ts`, in its numbered steps.
- Copy says "changed after the preview": `replan` and the signature in `game-importer.ts`.
- A file missing after a failed copy: the outcome handling and the check at the end of `copy`.
- Undo: History (`applyStreamedFiles` records the change).
