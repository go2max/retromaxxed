# Drop games on the Games tab

## What it does
A "Drop games here" box at the top of the Games tab, with a "Choose files" button. Files, folders and zips dropped on the page go into the same "Add games" engine as Choose files. The Add games screen shows the games per console, the one line of what was left out, and one "Add N games" button. A drop on a game's row still changes its picture.

## Files
- `src/core/games-drop.ts`: the drop check (plain absolute paths, 2,000 entries, no `..`, not on the card), the folder walk with its limits, the console named by a folder.
- `src/core/game-import.ts`: a file's folder hint decides the console only where several consoles share its type. The person's choice for the type still wins.
- `src/main/tools/game-importer.ts`: `stageDrop` walks the paths and keeps them in the main process. `choose` takes `fromDrop`, so a second drop is added to an open plan.
- `src/main/index.ts`: the `games:drop` channel (listed in card-writers.test.ts as read-only).
- `src/preload/index.ts`: reads every dropped path with `webUtils.getPathForFile` and sends them to the main process only.
- `src/renderer/src/Games.tsx`, `Report.tsx`, `tools/index.tsx`, `tools/game-importer/tool.tsx`: the drop box, the page highlight, the start request, the screen's drop target and summary.
- Guide: `docs/guide/add-games.md` (new), `docs/guide/store-games-zip.md`; help: `data/help/jobs-a.json`.

## Decisions
- The window never gets a path. The preload holds the paths for the instant of the drop and sends them with the call; main keeps them until the tool looks.
- A folder walk is limited to 6 levels and 2,000 files. Links, devices, hidden and system files, and files no console uses are counted, never listed one by one.
- The first preview is recorded the way the plan action records it. Before, Copy after a fresh choose was refused, because the signatures had different shapes.
- A drop row stops the page's drop handler, so a picture drop and a games drop never both run.

## Not done
- Zips: the one kind of game inside a zip is not read (no listing of archives for this yet). Zips are sorted by their file type only.
- Disc files (.bin, .iso, .chd, .cue) are not read by the disc readers. They use the one question per type.
- No card open: the box is only on the Games tab, so a drop elsewhere does nothing.
- While a copy runs, a drop on the Add games screen is refused by the busy flag, but no sentence says "wait" yet.
- Undo and "Drop more" buttons on the end screen: Undo is in History and the Games list notice; no new button.
- The sorted list and the end state were not captured in the real app with a real drop. A headless drop has no computer paths, so the screenshots used the Choose files route with the file dialog answered by the script.

## Tested
- `test/games-drop.test.ts`: drop check (bad input, too many, `..`, card path with slashes and case), walk with fake computer (left-out counts, depth, file limit, read errors), console by folder name, one question per type, the person's choice wins. A mutated card check fails the test.
- `test/game-drop-tool.test.ts`: card path refused, folder sorted and left-over line, second drop added, copy bytes and Undo, unstaged drop refused, folder with no games refused.
- House tests (card-writers, filling-in-fields, always-asked, help-coverage, help-word-links, theme-contrast, temp-folders, tools-folder, handheld-*, guide-names, css-braces, renderer-no-node, app-name) pass. tsc, build, `scripts/check-start.mjs` pass.
- Pictures: `work/drop/empty-light-1080.png`, `drag-light-1080.png`, `sorted-light-1080.png`, `sorted-dark-640.png` under the scratchpad.

## If this breaks, look at
- A drop does nothing: `dropGames` in `src/preload/index.ts` (the path list) and `onDrop` in `Games.tsx`.
- A folder's games go to the wrong console: `consoleForFolderName` and the `folder-name` branch in `planImport`.
- Copy says "Preview again": `choose` in `game-importer.ts` must record the same signature as `planAction`.
