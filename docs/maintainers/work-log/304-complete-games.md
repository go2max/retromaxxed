# 304: Is it complete? (step 1 of the owner's wish)

**What it does.** Says whether a game file is whole, from its own header or record, without an emulator. Verdicts: complete, incomplete (certain, with the share when known), looks damaged, can't tell. Used when games are added (the importer refuses incomplete files before any copy) and on the check-up page: "Check that my games are complete", then "Put aside the incomplete ones" with one Undo. Ports are judged by `ports-complete.ts`.

**Files.** `src/core/game-complete.ts` (per-kind checks), `src/core/game-complete-card.ts` (whole card, 10,000 max), `src/core/ps1-disc.ts` (`neededEnd`), `src/core/game-import.ts` + `src/main/tools/game-importer.ts` (check on pick), `src/main/tools/check-up.ts` (`complete*` actions, set-aside through `planArchive`/`applyPlan`/`undoChange`), `src/renderer/src/tools/check-up/CompleteGames.tsx`.

**Decisions.**
- "Incomplete" only when the format's own size or table says more data is needed and the missing end is not one run of padding (a trimmed copy). Otherwise can't tell.
- Not judged, so never incomplete: Mega Drive end address, SNES size byte (rounded up), GBA header checksum, CSO layout (sources disagree on alignment), zip (only the quick check).
- A file that doesn't start like its kind is looks damaged, not incomplete. A read error is can't tell.
- Ports: `ports-complete.ts` (from batch-6). A script with a broken body or a missing folder is "not complete": not set aside, told to install again.
- Do it for me ticks incomplete games; Let me decide ticks none.

**Checked against public sources (second pass).**
- CHD v5 header and 16-byte map header, data at mapoffset+16, length BE at map start: MAME `chd.h`, `chd.cpp` (github.com/mamedev/mame). Confirmed on real chdman output: expected end = file size exactly.
- 7z start header, CRC over bytes 12..31, next header relative to byte 32: 7zFormat.txt and 7zIn.cpp (github.com/ip7z/7zip).
- NES / NES 2.0 sizes and exponent form: nesdev.org/wiki/INES, /wiki/NES_2.0.
- Game Boy ROM size code and header checksum: gbdev.io/pandocs (Cartridge Header).
- PBP eight offsets (DATA.PSAR at 0x24): PSP developer wiki, as quoted in search.
- SNES header locations and checksum pair: snes.nesdev.org/wiki/ROM_header (the size byte rounds up, the copier rule is not documented there).
- Not confirmed: Mega Drive (segaretro and plutiedev blocked), GBA (gbatek truncated, mGBA source has no checksum), CSO (no authoritative spec reached).

**Real files.** chdman (apt `mame-tools`) made `made-by-chdman.chd` from made-up bytes; the fixture and a cut copy are in `test/fixtures/game-complete/`. Homebrew ROMs: no free repository could be reached from this session, so no real GB/NES/SNES homebrew was checked.

**Not done.** Windows run. Full (CRC) zip mode on a screen. A real card.

**Tests.** `test/game-complete.test.ts` (each kind: whole, cut, trimmed, padded, hostile), `test/game-complete-chdman.test.ts` (real chdman files), `test/game-import-complete.test.ts`, `test/game-complete-card.test.ts` (ports, stop, progress, 10,000), `test/game-complete-aside.test.ts` (set aside, saves kept, Undo identical). A broken padding rule made three tests fail; restored.

**Done when (issue #304, step 1).** Complete, incomplete, looks damaged, can't tell for the kinds above: met as far as verified. Runs before a game goes to a card: met. Whole card on request: met. Incomplete never copied: met. Set aside with Undo, saves kept: met. Port that isn't complete points to installing again: met.

**If this breaks, look at.** `checkComplete` (`src/core/game-complete.ts`), `completeFor` (`src/main/tools/game-importer.ts`), `checkCardGames` (`src/core/game-complete-card.ts`), the `complete*` actions (`src/main/tools/check-up.ts`).
