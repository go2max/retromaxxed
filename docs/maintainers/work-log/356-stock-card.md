# 356: What the first real stock card taught us (partial)

Refs #356. Branch issue-356-stock-card. Not closed: several items are not built. See "Not done".

## What it does
- **Damaged-file check** (src/core/card-scan.ts): reads a card's files with small reads (start, and end for zips and pictures). Lists squashfs cut off or without its header, zips with no end, pictures with a wrong start or no end, scripts with zero bytes. Worst first. A file that can't be read is "couldn't read", never fine. Stops at 40,000 files, can be stopped.
- **Quit** (src/main/index.ts): SIGTERM and SIGHUP quit the app at once when nothing is being written. While a card is written, it waits for the current file (the busy flag), then quits. No question is shown then.
- **Mac first start** (docs/run-the-app.md, docs/guide/first-start-mac.md): Apple's current steps, checked on Apple's page on 29 December 2026.
- **Closing the app** (docs/guide/app-closed.md): what happens on close.

## Decisions
- New module name src/core/card-scan.ts. A first attempt used card-health.ts, which already exists (#282, card test history). That overwrite was caught before push and reverted.
- Only certain signs count as damaged. Odd but unproven things are "worth a look" (empty script, JPEG end missing).
- Paths in results use "/", never join().
- Exit bug found on the way: Electron ignores a second app.quit() during a quit. The app stayed open with no window after a normal quit. Fixed with app.exit(0) after the cleanup; onAppQuit runs first.

## Read-back (not done)
Writers are many: about 20 files in src/core and src/main write to a card (move, changes, backup-place, picker-copy, backup, ledger, save-vault, handheld, bring-over, card-capacity and more). None was checked for read-back in this session. The computer's cache means a read right after a write can come from memory, so the honest check is after eject and re-insert. Not started.

## Not done
- Health check not wired into the check-up page or the tools (needs a window, ids only, and screenshots).
- Read-back after every copy; the list of writers above.
- PortMaster official checksums (no checksum file in the repo yet).
- Autosave offer (data/handheld-settings.json, autosave_interval) and the save-only-on-close line.
- Shutdown picture or line in the handheld app.
- Wrong clock: no change to "newer" wording.
- Many damaged files: advice text not shown in any window yet (the list carries the advice per file).
- Known problems link: none of the health findings link yet.
- Windows and macOS shutdown: not tested. Electron's session-end is not in this version's types, so only SIGTERM/SIGHUP are handled.
- Busy-while-writing quit: not tested on a card (none here); only the idle quit was timed.
- Mac picture: none, no Mac here.

## Tests
- test/card-scan.test.ts: made-up card with every fault (cut-off, no header, zero bytes, zip with no end, bad PNG, early PNG, odd CHD, wrong JPEG) plus healthy files; unreadable file is not fine; 40,000 in-memory healthy files give no alarm, stop at the limit; cancel; progress in groups. Break-check: disabling the cut-off check fails the test.
- Run: 45 tests pass (card-scan and the #282 card-health file). tsc clean. Build clean.
- Real app: idle SIGTERM exits in about 0.1 s (two runs). Before the fix it stayed up.
- Not run: screenshots (no UI change), real card, 640/1080 and both themes.

## If this breaks, look at…
- A healthy file flagged: src/core/card-scan.ts (judgeFile).
- App stays open after quit: src/main/index.ts (will-quit, askToQuitForSystem).
- Mac steps out of date: docs/guide/first-start-mac.md, docs/run-the-app.md.
