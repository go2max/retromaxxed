# 166: Find a game, what was already there and what is new

## What it does
The handheld's own "Find a game" screen (handheld/screens/60-find-game.sh) already groups results by console with
counts ("Super Nintendo (4)"), has a console filter that lists only consoles with a match, has "All consoles", keeps the
search and the chosen console when you leave and come back, shows a message when nothing matches with a way to remove
the last letter, cuts long names, and reads 5,000 and 10,000 games in timed tests. Those parts were checked against the
issue and are not changed.

New in this change: accents are ignored in the search. Before, `pokemon` did not find `Pokémon` and "Browse by letter"
put `Élan` under "Other"; the guide already said it did. Now the index stores each name as the duplicate rules fold it
(the same `fold()` the Find duplicates screen uses: accents off, lower case, punctuation as spaces), and matching and
the letter counts use that stored key.

## Files
- `handheld/screens/60-find-game.sh`: index header is now version 4 (so an old index is rebuilt once); each game row has
  an eighth column, the folded name; the three matching awk programs read that column.
- `test/handheld-duplicates-screen.test.ts`: the header expectation is version 4.
- `test/handheld-find.test.ts`: new tests: accents in search and in Browse ("pokemon", "uber", Élan under E); the same
  game on three consoles (three sections, Browse count 3); a long name on a 480 by 320 screen (16 rows, 48 columns).
- `docs/guide/handheld-app.md`: the Find a game line.

## Decisions and why
- Shoulder buttons (L1, R1) are NOT made into "jump to the next console". The handheld's input is gptokeyb
  (write_key_file in handheld/app.sh) which sends L1 as PageUp and R1 as PageDown, and dialog uses those keys to scroll a
  page. The app cannot tell a shoulder press from a PageUp press, and dialog has no key for "next heading". Doing it needs
  a different key map and a list that skips headings: a change to the input that only a real handheld can check.
- "Open from inside a console starts with that console" is not built: this screen is opened from the app's menu, not from
  a console, so there is no console to start with.
- "Launching a game from the results keeps the search" is not met as written: this screen never starts a game (see the
  guide). What is tested is leaving the screen and coming back, which keeps the search and the filter.
- The change to EmulationStation's own menu is not made here: it is another project (issue text), offered there.
- Same game on several consoles: one section and count per console; nothing merged.

## Not done or not tested
- Not tried on a real handheld: L1/R1 behaviour, screen sizes 640x480 and 480x320 (tests use the fake dialog only).
- The 5,000 and 10,000 game timed tests were run after the fold change (timings in the test log).

## If this breaks, look at
- "Pokémon" not found by "pokemon": the fold() call in FIND_ROWS_AWK (60-find-game.sh) and the FOLD table in
  handheld/awk/duplicate-lib.awk (built by src/core/handheld-duplicates.ts).
- An old index that does not match: the header version in FIND_HEAD (60-find-game.sh) must match the test expectation.
