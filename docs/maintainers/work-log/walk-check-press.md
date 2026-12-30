# Press the check-and-repair buttons (walk)

## What it does
A script presses each "Check and repair" tool through the real window (Playwright and Electron, under a virtual screen). It opens each tool from Tools. For six tools it does the main action and the wrong way, and checks the card and History. The other 17 are only opened, and say so.
Run it with: `xvfb-run -a node scripts/walk/check.mjs <work folder>`. `ONLY=ports,ps1-cards` runs a few. It exits 1 on any fault.

## Pressed so far (sample card)
- Ports: show, preview, set aside, undo. A file added after the preview is refused, and nothing moves.
- PlayStation games and memory cards: the playlist button opens its tool; looking changes nothing.
- Check a new handheld's card: Start the check; the card is unchanged; a tick is counted.
- Deleted files: cancel in the dialog; a made-up file that is not a card copy.
- Install PortMaster: a made-up non-zip, then Preview.
- Not pressed: Save the report (check-up) needs a file dialog. Card capacity writes a big test file to the card, so it is not pressed here.

## Faults found and fixed
1. Ports: a file added to a port after the preview was left behind, and the screen said "Set aside". Now the set-aside works out the same files again and refuses if they differ. `src/main/tools/ports.ts`. Guard test: `test/ports-actions.test.ts` (it passes before and after, so it guards the mechanism rather than failing first).
2. Deleted files: a part that is not FAT was labelled "FAT32" in the heading, while the line under it said it is not FAT32. `src/core/fat32-dir.ts` now gives no format there. Tests added first and failed first: `test/deleted-scan.test.ts`.

## Decisions left open (not changed)
- Ports: undo leaves a copy in the app's own record folder; set aside leaves an empty port folder (the existing test already says so).
- Ports and PortMaster: a file named .zip is accepted until Preview or Copy; its content is read only then.
- PlayStation: a failed scan replaces the whole tool with one line and no retry button.

## Second round
- Ports guard: `test/ports-window-way.test.ts` runs the window's order (list, preview, add a file, apply). It fails on origin/main's code and passes with the fix.
- PlayStation: a psx that is a file was shown as "no psx folder" (an empty card). Now refused with a plain reason, and a refused or failed look has "Try again". Test: `test/ps1-psx-unreadable.test.ts`.
- Empty port folder after Set aside: the menu does not list it, and Undo puts the files back. Left as it is.

## Not done
- Not pressed: deleted-recovery with a real card image; portmaster-install's download; card-capacity; the other 17 tools beyond opening them (the script says "opens (not pressed yet)" for those).
- Not run on a real card or handheld. The sample card is a folder in a temp folder.

## If this breaks, look at
- The walk script first: `scripts/walk/check.mjs`. "launch failed" usually means the app's settings lock is taken, so the script gives each run its own settings folder.
- For Ports: `apply` in `src/main/tools/ports.ts` and `sameFiles` there.
- For Deleted files: `base(...)` in `src/core/fat32-dir.ts`.
