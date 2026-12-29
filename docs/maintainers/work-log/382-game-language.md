# 382: Language, region and version of a game (part 1 only)

**Status: part 1 of 4 done. Parts 2 to 4 are not built.** Nothing is shown in the app yet.

## What it does now
`src/core/game-release.ts` reads a game's language, region and version:
- from the **file name**, by the public naming conventions: No-Intro (https://wiki.no-intro.org/index.php?title=Naming_Convention, read on 29 December 2026) and Redump (http://redump.org/faq/). Two-letter codes in parentheses ("(En,Fr,De)"), full names, "[T+Eng]" as English, "(Rev 1)", "(v1.1)", "(Build 0412)", "(Beta 2)".
- from the **game itself**, a few bytes at a time, reusing the header checks in `src/core/rom-header.ts`: Game Boy (destination, mask version), GBA (region letter, software version), SNES (country, version, the header that passes), Mega Drive (serial revision, region letter), DS (version byte).

Test file: `test/game-release.test.ts` (26 tests).

## Decisions
- The brief named `src/core/game-facts.ts`, but that file already holds the Games filter facts. The new module has its own name.
- The menu's source (EmulationStation-fcamod `es-app/src/MetaData.cpp`, read 29 December 2026) has **no language, region or version tag**. So nothing can be written through the details editor. All of it has to go into the app's own record (part 2).
- A region is never a language. A name with only "(USA)" gives no language.
- Name and game are kept apart; `factsText` shows both. Nothing is settled between them.

## Not done
- Part 2: the app's own record on the card (keyed by console, path and size, moved with renames). Would follow `src/core/game-tags.ts`.
- Part 3: the details lines and the "Note language and version for all games" job.
- Part 4: use in the suggestion. `src/core/one-copy.ts` is on `issue-382-one-copy`, not in this branch. The functions `languageOf`, `versionOf` and `factsText` are ready for it.
- PS1 (disc id from SYSTEM.CNF), PSP, NES: no reader.
- Not tested: a real ROM file of each console. Headers are made up in the test, from the public layouts.
- The 10,000 test covers names only.

## If this breaks, look at
- A wrong region: the country tables in `game-release.ts` (`SNES_COUNTRY`, `MEGA_DRIVE_REGION`, the Game Boy destination byte at 0x14A).
- A wrong language: `LANGUAGE_CODES`. Only codes with a capital and a small letter count.
