# 168 Advanced filters for the games list

**What it does.** "More filters" panel on the Games tab: about the game, on this card, played. Filters narrow
between groups and widen inside one. Missing and unreadable details never match. Chips, Clear all, a count, and a
no-match hint naming the filter to loosen. Filters can be saved on this computer. A filtered list can become a
collection. "Also look inside the game files" (off by default) reads the header inside each game file, and inside
the one game of a zip.

**Files.** Core: `game-filter.ts`, `game-facts.ts`, `saved-filters.ts`, `rom-header.ts` (headers and checks),
`game-zip.ts` (one game inside a zip, via yauzl), `game-inner.ts` (walk over files). Main: `tools/game-filter.ts`,
`tools/saved-filters.ts`. Window: `useGameFilters.ts`, `games/*`. Tests: `test/game-filter*`, `game-facts`,
`saved-filters`, `rom-header`, `game-zip`, `game-inner`.

**Header layouts** (public docs): Pan Docs (Game Boy), GBATEK (GBA, DS, N64 byte orders), SNES internal header,
Sega Mega Drive and Master System notes. A header must pass its own check: logo and checksum, fixed byte and
complement, SNES checksum pair with map bit, "SEGA", DS CRC-16, "TMR SEGA" with BCD code. Otherwise "couldn't read".

**Zips.** The first 80 KB of the one game entry at most, 5 s limit, stream always closed. Two games, no game,
password (bit 0), damaged zip: each has its own count. 7z is counted as "7z not looked into", not an error.

**Decisions.** Missing never equals 0. Unknown (unreadable list, bad header) matches nothing. `read` and `match`
are one tool and cancel each other, so matches wait for reads. Header results are kept in `inner-titles.json` in the
app data folder, by path, size and time.

**Not done.** PS1 and PSP disc IDs. NES has no title. No real ROMs or Windows run; layouts are tested with headers
built in tests. 7z contents.

**Tests.** game-filter (44), tool (7), game-facts (9), saved-filters (7), rom-header (28), game-zip (13: real zips
with stored and deflated entries, two games, password, damaged, SNES 64 KB into the file, 5,000-file cancel),
game-inner (7). One check broken on purpose (Game Boy checksum, and the zip password check) and its test failed;
both restored.

**Screen.** Sample card copy with two zips built by the script: Words "zipfindme", names and details, 1080 light
shows both games and the counts line. Screenshots are in the work folder, not committed.

**If this breaks, look at.** `readInnerHeader` in `rom-header.ts`, `inspectZip` in `game-zip.ts`,
`readInnerHeaders` in `game-inner.ts`, and the read/match ordering in `useGameFilters.ts`.
