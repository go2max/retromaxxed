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

## Undo, drops and the kept question
- Undo runs inside the card's busy flag (context.change) and is recorded in History by the History undo (undoAndRecord). It takes back only the newest change of the card that is still done. Anything else gets one plain sentence.
- A drop adds to a plan only when that plan is on the screen: the window sends its planId. Leaving the tool or Drop more starts fresh.
- After a copy, files that still need a console stay as a plan of their own; the end says "One file still needs a console." and Undo says what it takes back.

## Open questions do not block
Copy adds the ready games at once; a file with an open question stays listed under the one button, and is added after it is answered.

## Not done
- Only .zip is listed for its contents. 7z is not listed (its reader needs the 7-Zip helper), so 7z files are questions.
- Discs: only a PlayStation boot name decides, and only when the console takes that file type (psx does not take .bin, so a lone .bin stays a question). CHD and CUE are not read for their contents.
- A drop during a copy waits only on the Add games screen; from another tab the copy's screen may be gone and the drop starts a new plan.
- The disc path has no end-to-end test (only the rule and the planner).
- test/game-importer-tool.test.ts "file that fails in a copy" is timing-sensitive (a background write during the copy); it passed on rerun, not changed here.
- The handheld line after a copy is from main; it stays under the buttons.

## Tested
- `test/games-drop.test.ts`: drop check (bad input, too many, `..`, card path with slashes and case), walk with fake computer (left-out counts, depth, file limit, read errors), console by folder name, one question per type, the person's choice wins. A mutated card check fails the test.
- `test/game-drop-tool.test.ts`: card path refused, folder sorted and left-over line, second drop added, copy bytes and Undo, unstaged drop refused, folder with no games refused.
- House tests (card-writers, filling-in-fields, always-asked, help-coverage, help-word-links, theme-contrast, temp-folders, tools-folder, handheld-*, guide-names, css-braces, renderer-no-node, app-name) pass. tsc, build, `scripts/check-start.mjs` pass.
- Real drop: `work/drop/shots2.mjs` drops real files (from a file input, so the preload gets their paths) on the Games page: a question stays open, answering adds the rest, Undo takes them back, a picture dropped on a row opens the picture change, and a drop with no card says to open one. Pictures under `work/drop/`.

## If this breaks, look at
- A drop does nothing: `dropGames` in `src/preload/index.ts` (the path list) and `onDrop` in `Games.tsx`.
- Undo says "already taken back" or "Something else was changed": `undo` in `src/main/tools/game-importer.ts`.
- Zip or disc goes to the wrong place (it should be a question): `contentsOf` in `game-importer.ts`, `game-contents.ts`.
- A folder's games go to the wrong console: `consoleForFolderName` and the `folder-name` branch in `planImport`.
- Copy says "Preview again": `choose` in `game-importer.ts` must record the same signature as `planAction`.
