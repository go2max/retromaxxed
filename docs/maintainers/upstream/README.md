# Changes for the handheld menu (EmulationStation fork)

These are changes for the menu of the handheld, in the upstream project
https://github.com/christianhaitian/EmulationStation-fcamod (C++, MIT).
We cannot install that project here. The owner may offer the change to it later.
Nothing has been posted to that project.

Base commit for every patch: `189b9f8` (`Add zram control to advanced settings menu`, the default branch head when the source was fetched (a shallow clone)).

## 1. Hold a direction and the highlight glides (issue #121)

File: `es-hold-to-slide.patch`

Before: on the on-screen keyboard, each press moves the highlight one key. Holding a direction does nothing more.
Lists already scroll while a direction is held.

After: the keyboard works like the lists.

- A tap moves exactly one key. The tap's own step is taken by the normal input path, as before.
- Hold a direction: after 500 ms the highlight starts to glide, one key every 114 ms.
  The 500 ms is the list's first scroll tier, and 114 ms is the list's second tier.
- Release the direction: the glide stops at once.
- The glide stops when the highlight leaves the keyboard (for example to the text box) and at the keyboard's edge.
- Closing the keyboard ends it, because the popup is deleted.

Files changed:
- `es-core/src/guis/KeyboardHoldRepeat.h` (new): the timing only, with no SDL or GUI types.
- `es-core/src/guis/GuiTextEditPopupKeyboard.h`: the new member and `update()` override.
- `es-core/src/guis/GuiTextEditPopupKeyboard.cpp`: `updateHoldRepeat()` runs first in `input()`, and `update()` moves the cursor.

### How it was tested

- `tests/keyboard-hold-repeat-test.cpp`: a standalone check of the timing, with simulated 16 ms frames. Eight cases: tap moves nothing extra; hold gives the first glide step at about 500 ms and steps 112–128 ms apart; release stops; a different release does not stop; stop halts; a new press restarts the delay; a 2 s hitch gives 13–14 steps; press (0,0) stops.
  Run: `g++ -std=c++14 -I<upstream>/es-core/src/guis tests/keyboard-hold-repeat-test.cpp -o khr && ./khr` → `all passed`.
- Break check: with the release rule removed, three checks fail (tap, release).
- Compile check: `GuiTextEditPopupKeyboard.cpp` compiles on Ubuntu 24.04 (g++, the upstream CMake configuration, SDL2, FreeImage, FreeType, cURL, VLC, RapidJSON and pugixml from the upstream submodule).
- The patch applies cleanly with `git apply --check` to a clean export of `189b9f8`.

### Not tested

- The whole program was not built or linked. It needs the `go2` library (`go2/display.h`), which is only on the handheld.
- Nothing has run on a real handheld. The feel (the 500 ms delay, the 114 ms rate) is a first guess, taken from the lists. It needs checking by hand.
- Key repeat: `InputManager` ignores SDL's own key-repeat events, so the glide comes only from the new timer. Not checked on hardware.

### Pull request text for the upstream project

Title: Keyboard: highlight glides while a direction is held

On the on-screen keyboard, holding a direction now moves the highlight like the lists do: a tap moves one key, and after 500 ms of holding the highlight glides, one key every 114 ms, until the direction is released, the highlight leaves the keyboard or the keyboard closes. The timing comes from the existing list scroll tiers. The logic is in a small header (`KeyboardHoldRepeat.h`) with no SDL or GUI dependencies.

Tested: a standalone test of the step timing (tap, hold, release, stop, restart, long frame), with a break check. `GuiTextEditPopupKeyboard.cpp` compiles on Ubuntu 24.04 against the upstream dependencies.
Not tested: a full build (needs `go2`), and a real handheld. Timing values are not yet checked on a device; a short video from a handheld would help.

### Still needed

- A short video from a real handheld, holding a direction on the keyboard, showing the delay and the glide and the stop at release. Without it the timing is a guess.

## 2. Quick search results grouped by console (issue #166)

File: `es-search-by-console.patch` (applies on its own and together with `es-hold-to-slide.patch`, in either order)

Before: Y in the console list opens quick search. The result is one flat list of games from every console, sorted as usual. Nothing shows how many matches each console has, and there is no way to pick one console.

After: Y, then type. The next screen lists only the consoles that have a match, each with its count, such as `Super Nintendo (4)`.
- `All games (N)` opens the flat list, as before.
- A console row opens that console's own list, filtered by the same text.
- If nothing matches: `Nothing found for "text"`, then `Search again` and `Show all games`.

Files changed:
- `es-app/src/SearchByConsole.h` (new): the counts, the total, which consoles have a match, and the next match with wrap-around. No SDL or GUI types.
- `es-app/src/views/SystemView.cpp` and `.h`: quick search now leads to that screen. The counts use the same filter the list uses.
- `docs/maintainers/upstream/tests/search-by-console-test.cpp` (new): a standalone test of the grouping rules.

### How it was tested

- `search-by-console-test.cpp`: standalone, all checks pass. Break check: a stepper that does not skip empty consoles makes five checks fail.
- `SystemView.cpp` and `GuiTextEditPopupKeyboard.cpp` pass a syntax check (`g++ -fsyntax-only`, against the Ubuntu 24.04 packages for SDL2, FreeType, cURL, RapidJSON, pugixml and the rest) on the base with both patches applied.
- Both patches apply with `git apply` to a clean export of `189b9f8`, in either order.

### Not tested

- The whole program was not built or linked. It needs the `go2` library, which is only on the handheld.
- Nothing has run on a real handheld, with any theme, or with several thousand games. Speed is not measured.
- The new screen was read against the code, not pressed on a screen.
- Running a search resets each console's own filters (genre, players and so on), the same way the all-games search already does. Not checked by a player.

### Not done from the issue

- Sections with headings inside one list. The screen uses one row per console instead, because headings would need changes in every list view (see the #121 note).
- Shoulder buttons jump between consoles. In this screen they move 6 rows, which is the menu's existing behaviour.
- Opening search from inside a console with that console selected.
- Remembering the search and console when a game is launched and the player comes back.

### Words the owner could post upstream (we have posted nothing)

> Quick search (Y in the system list) now lists only the consoles that have a match, each with its count, such as "Super Nintendo (4)". Choosing a console opens its results; "All games" opens the flat list as before. When nothing matches, it says so and offers "Search again" and "Show all games". Patch: `docs/maintainers/upstream/es-search-by-console.patch` in go2max/rk3326-studio, against 189b9f8. Not tried on a real handheld yet.

