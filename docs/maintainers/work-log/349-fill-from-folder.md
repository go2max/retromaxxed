# 349: Fill this card from a folder

## What it does
Copies console folders from a folder on this computer onto a card's games partition. Read-only on the source.
Tool id `fill-from-folder` in the Tools tab (group Games). Actions: pick, run, check, again.

- `planFill` (src/core/fill-card.ts): finds the console folders (or the one folder inside holding them, such as
  "roms"). Refuses source/target overlap. Lists sections; counts saves, BIOS, artwork, themes, ports. Leftovers
  (._ files, .DS_Store, System Volume Information, Trash, links) and cut-off or damaged discs (complete-game check,
  game-complete-card.ts) are listed with the reason and not copied. Tools folder left out. Space counts whole clusters.
- `runFill`: copies ticked sections through copyJobs (bring-over.ts). part = saves | rest | all. Each finished file is
  recorded in .rk3326-studio/fill-state.jsonl (size, SHA-256, time).
- `checkFilled`: reads recorded files, 4 at a time, with progress and stop. Saves and gamelists that differ, or files
  newer than their copy, are "changed since copy", not faults.
- `setAsideRows`: moves differing non-save files into .rk3326-studio/fill-set-aside/<stamp>/, then they copy again.
  Saves and gamelists are asked, never moved.

## Files and decisions
- Engine: src/core/fill-card.ts, fill-estimate.ts; copy loop reused from bring-over.ts (copyJobs).
- Tool: src/main/tools/fill-from-folder.ts (writes go through context.change). Page: renderer tools/fill-from-folder/.
- Entries: Add games ("A whole folder"); end of Make a games card.
- Resume by stored size and SHA-256. No undo from History: the page says so, and to empty the card, make it new.

## Tested
- 25 engine tests; full card (write limit mid-copy) test; 20,000 files planned in about 2.5 s.
- Real app (sample card, "Do it for me", 501 files, Stop, Go on, read back 501 fine). Pictures looked at: 1080 light, 640 dark.
- Speed, per-file sync kept: 5,000 files of 64 KB in 18.9 s (265 files/s); 2 GB in 21.1 s (97 MB/s).
- tsc --noEmit and npm run build pass.

## Not done
- "Set up my handheld" entry: not wired (that screen is a separate wizard; needs App wiring).
- "Let me decide" screen not pictured; "Copy these again" not run in the real app.
- Eject tested only by code path. History undo not wired; the ledger records each copy.

## If this breaks, look at
- src/core/fill-card.ts (planFill, runFill, checkFilled); src/core/bring-over.ts (copyJobs).
