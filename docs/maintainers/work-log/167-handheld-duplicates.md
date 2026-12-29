# 167: Find duplicates on the handheld

## What it does
A "Find duplicates" entry in the handheld app's Tools menu. It finds copies of one game by name and tags, with the rules
the computer uses (region, discs, versions, tags; arcade and ports left out). It lists the groups by console and shows
the copy to keep (a copy with a save first, then the chosen region or the region order). "Put away the other copies"
hides them in the menu at the next start (the gamelist's hidden tag). "Put away games" brings them back. Nothing is
deleted or moved. A copy with a save is never offered. "One per game" hides the copies not kept from Find a game.
Removing the app brings put-away games back.

## Files
- `handheld/screens/65-find-duplicates.sh`: the screen. `handheld/awk/`: the rules and grouping, in awk.
- `src/core/handheld-duplicates.ts`: writes the rule tables (from data/*.json and consoles) into the app and boot at build.
- `handheld/screens/60-find-game.sh`: index rows gained size and save (version 2); the "One per game" filter.
- `handheld/payload/boot.sh`: the start-up stage (request, record, backup, undo on removal).
- Tests: `test/duplicate-table.tsv` (one table), `test/handheld-duplicates.test.ts` (desktop and awk on it),
  `test/handheld-duplicates-screen.test.ts` (screens, start-up stage, power cuts, odd names, 10,000 games).

## Decisions and why
- Hide, not move: only the gamelist tag changes, so bringing back gives the same bytes.
- The change waits for the start, as Clean up Last Played does (EmulationStation never writes over it).
- Only a game that was not hidden before is recorded, so bringing back never unhides a game the user hid.
- Both sides read one table; add a case there when they could differ.

## Checked
- 20 handheld and duplicate test files, 410 tests pass; typecheck and build pass.
- Shared table: desktop and awk agree, with and without a region. A broken rule fails both awk checks.
- Power cut at each step (record, gamelist, request): the next start gives the same result.
- 10,000 games: whole app run 2.9 s; grouping pass 0.37 s (mawk, shared sandbox, not a handheld).

## Not done, and not tested
- Move to an archive folder: not built. Real handheld not tried; screens checked with the fake dialog only.
- Names with a line break are left out, with a note in Find a game (as the index does); never put away.
- Saves in sub-folders are not seen; sizes are the game file only.
- "One per game" runs the grouping again on each list refresh (0.37 s here).

## If this breaks, look at
- Groups differ from the desktop: `handheld/awk/duplicate-groups.awk`, then the table test.
- Put away does nothing: `apply_duplicates` and `dup_apply_folder` in boot.sh; `handheld-changes.txt` says why.
- A hidden game stays hidden after bringing back: `dup_drop_backs` and the record file.
