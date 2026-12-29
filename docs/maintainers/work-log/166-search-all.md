# 166: Find a game, the rest of the console list

## What it does
Adds to the "Find a game" screen (see 166-handheld-find-game.md). The console menu's first choice is now "All consoles
(N)", as the issue names it. Choosing it shows every console again. A test checks that the screen after "All consoles"
really lists the other consoles again.

Also tested now: after looking at a game (its console and place) and pressing OK, the results come back with the same
letters and the same chosen console.

## Files
- `handheld/screens/60-find-game.sh`: the label "All consoles (N)" and its case line.
- `test/handheld-find.test.ts`: label updated; the "All" test now reads the last results menu; new test for going back
  after a game; the timed test is now 10,000 games.
- `docs/maintainers/work-log/166-search-all.md`: this note.

## Decisions and why
- Starting a game is NOT built. EmulationStation's launchGame (es-app/src/FileData.cpp, lines 276 to 346 of
  christianhaitian/EmulationStation-fcamod, master) closes its own window first, then runs a command from
  es_systems.cfg with %ROM%, %EMULATOR%, %CORE% and %GOVERNOR% filled in. The game's emulator and core can come from
  the game or the system, and the governor from settings. Doing that from a dialog screen needs the window closed the
  same way, the same per-game choices, and a root wrapper for performance. None of that can be tested here, and a
  wrong quote would run a name as a command. The screen shows the console and place instead.
- I did not read dArkOS's source. The perfmax wrapper is therefore unchecked.
- "All consoles" was renamed from "All" so the choice reads the same as the issue.

## Not done, and not tested
- Starting a game (above).
- Shoulder buttons: the app reads only the d-pad and two buttons.
- Not on a real handheld. `dialog` is not installed here, so the menus are run through a fake dialog.
- Linux only, like the other handheld tests.

## Timing (10,000 games, 10 consoles)
This sandbox, not a handheld: first open (index built) 1276 ms; second open (index reused) 992 ms.

## If this breaks, look at
- The console menu in `find_pick_console` and the "All consoles (" case line.
- `find_results`: the filter kept in FIND_FILTER and the letters kept in FIND_LETTERS when a game is shown.
