# 168 Advanced filters for the games list

**What it does.** A "More filters" panel on the Games tab: about the game, on this card, played. Filters narrow
between groups and widen inside one. Missing and unreadable details never match. Active filters show as chips,
with Clear all, a count, and a no-match hint that names the filter to loosen. Filters can be saved on this computer.
A filtered list can become a collection. "Also look inside the game files" reads the header inside each game file.

**Files.** Core: `src/core/game-filter.ts`, `game-facts.ts`, `saved-filters.ts`, `rom-header.ts` (headers),
`game-inner.ts` (walk over files). Main: `src/main/tools/game-filter.ts`, `saved-filters.ts`. Window:
`src/renderer/src/useGameFilters.ts`, `games/*`. Tests: `test/game-filter*.test.ts`, `game-facts`, `saved-filters`,
`rom-header`, `game-inner`.

**Decisions.**
- Missing never equals 0 and never matches "less than". Unknown (unreadable list, bad header, odd year) matches nothing.
- `read` and `match` are one tool and cancel each other, so the window matches only after a read answers.
- Header layouts follow public docs: Pan Docs (Game Boy), GBATEK (GBA, DS, N64 byte orders), SNES internal header,
  Sega Mega Drive and Master System notes. A header must pass its own check (logo and checksum, fixed byte and
  complement, SNES checksum pair with map bit, "SEGA", DS CRC-16, "TMR SEGA" with BCD code). Otherwise "bad".
- SNES: both places passing is "bad", not a guess. Copier header (size mod 1024 = 512) shifts by 512.
- Header results are kept in `inner-titles.json` in the app data folder, by path, size and time.
- Archives (zip, 7z) are counted as not looked into: the existing archive reader only lists names.

**Not done.**
- Zip and 7z contents; PS1 and PSP disc IDs; NES has no title, so it says "no title inside".
- Not tested on real ROMs or a Windows machine; layouts are checked with headers built in tests.
- The inner-title cache file is written only after a read with the switch on.

**Tests.** game-filter (44), tool (7), game-facts (9), saved-filters (7), rom-header (28, one per console, wrong
checks, cut-off, copier, byte orders, hostile bytes), game-inner (7: cancel at file 300 of 5,000, cache, links).
One check was broken on purpose (Game Boy checksum) and its test failed; restored.

**Screen.** Sample card, 1080 light: switch on, counts line shows, nothing crashes. Look at it on a real card.

**If this breaks, look at.** `readInnerHeader` in `src/core/rom-header.ts`; `readInnerHeaders` in
`src/core/game-inner.ts`; the read/match ordering in `src/renderer/src/useGameFilters.ts`.
