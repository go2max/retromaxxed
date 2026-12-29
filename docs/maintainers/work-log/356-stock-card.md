# 356: What the first real stock card taught us (partial)

Refs #356. Branch issue-356-stock-card. Not closed: items below are not built.

## What it does
- **Damaged-file check** (src/core/card-scan.ts): small reads (start, and end for zips and pictures). Flags squashfs cut off or with no header, zips with no end, pictures with a wrong start or no end, scripts with zero bytes. Worst first. Unreadable files are "couldn't read", never fine. Max 40,000 files; can be stopped.
- **Check-up page** (src/main/tools/check-up.ts, tool.tsx): "Look for damaged files" runs only when asked, shows progress, has Stop, one list with advice per line. Many damaged files: back up, install nothing more, use a new card. No "worn out" or "fake" claim.
- **Quit** (src/main/index.ts): SIGTERM and SIGHUP quit at once when idle; while writing, wait for the current file, then quit. No dialog then.
- **Saves page** (Saves.tsx): says some games save only on close; offers "Write in-game saves to the card" (not changed from here). RetroArch detail under MoreChoices (#348).
- **After adding games** (game-importer): one line on closing the game and using the handheld's Shut down.
- **Mac first start** (docs/run-the-app.md, docs/guide/first-start-mac.md): Apple's steps, checked 29 Dec 2026.

## Decisions
- Module is src/core/card-scan.ts. An earlier attempt overwrote the existing card-health.ts (#282); reverted before push.
- Only certain signs are "damaged"; odd-but-unproven is "worth a look".
- Window gets partition names and paths inside them, never computer paths.
- Electron ignores a second app.quit() during quit: app stayed open with no window. Fixed with app.exit(0) after cleanup.

## Read-back (not done)
About 20 writer files in src/core and src/main write to cards. None checked. The computer's cache means a read right after a write may come from memory; the honest test is after eject and re-insert. Not started.

## Measured
- Real folder, 40,000 small files: 0 findings, 0 unreadable, 2.9 s, not stopped.
- In-memory 40,000 healthy files: 0 findings. Stop and progress tested.
- Idle SIGTERM on the built app: exits in ~0.1 s (three runs).
- Screenshots (sample card, which has its own made-up faults): check-up at 1080 light and 640 dark, list and advice seen; no sideways scroll at 640.

## Not done
- Known-problems entries are named as text, not linked.
- Healthy-card run on the app (no healthy made-up card in the app yet); only tests.
- Read-back audit; PortMaster checksums; the "newer save" clock wording.
- Shutdown picture; Mac picture (no Mac here).
- Windows and macOS shutdown untested; busy-while-writing quit untested (no card).

## Tests
- test/card-scan.test.ts (7), test/check-up-damaged.test.ts (3); the #282 card-health tests pass. tsc clean; build clean.

## If this breaks, look at…
- A healthy file flagged: src/core/card-scan.ts (judgeFile).
- Check-up list empty or wrong: src/main/tools/check-up.ts (damaged).
- App stays open after quit: src/main/index.ts (will-quit, askToQuitForSystem).
