# 166: Find a game on the handheld

## What it does
A new "Find a game" entry in the handheld app's Tools menu. You press letters from a list; each press adds one letter
and the match count updates. "Show results" is the first item. Results are grouped by console with counts. Choosing a
console heading shows only that console. Choosing a game shows its console and its place in the menu's list.
"Browse by letter" lists games by first letter with no typing. Nothing found says so and offers to remove a letter.

## Files
- `handheld/screens/60-find-game.sh`: the screen.
- `test/handheld-find.test.ts`: the screen run in bash with a fake dialog and fake root.
- `test/handheld.test.ts`: the entry list now ends with "Find a game".
- `docs/handheld-helper.md`: index file row, a bullet, the test list.

## Decisions and why
- The issue asks for EmulationStation's own menu (C++). The request was a screen in our app instead, since the system
  menu cannot be changed here.
- Letters are a dialog list: the app has only the d-pad and two buttons. Names match when they contain the letters.
- Index `rk3326-studio/find-index.tsv` on the home card, rebuilt only when a console folder's names, sizes and times,
  or a gamelist's contents, changed. Checksums, so a change in the same second still counts.
- Names: gamelist.xml, else the file name without its last extension. Only top-level files; sub-folders are skipped.
- Labels: full name from es_systems.cfg, matched by the folder in `<path>`; else the folder name.
- An unreadable, linked, cut-off or empty gamelist gets a note in the results. Names then come from file names.
- At most 400 games are listed; the rest are counted, with a message.

## Not done, and not tested
- Starting a game: not done. The menu's launch line needs root (sudo perfmax) and per-game emulator and core.
- Shoulder buttons: not done. The app reads only the d-pad and two buttons.
- Not tried on a real handheld. `dialog` is not installed here: menus checked through the fake dialog only.
- Linux-only tests, like the other handheld tests. A file name with a line break is not handled.

## Timing (5,000 games, 10 consoles)
This sandbox, 4-core Xeon 2.8 GHz, Linux 6.18, not a handheld. Whole app run: first open (index built) 954 ms;
second open (index reused) 755 ms.

## If this breaks, look at
- `find_build` and `find_stamp` in the screen: the index and when it is rebuilt.
- `find_model`: grouping, console filter, numbering, the 400 cap.
- `find_setup`: the rebuild check and the message when the card cannot be written.
