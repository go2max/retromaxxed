# 304: Test this game, and test while copying

**What it does.** "Test this game" under each Game Boy and GBA plain game (Games tab and Problems list). It runs the
quick test (60 s, mGBA, own process) on the card's file, read only, and says the result in plain words. In Add games,
an optional tick (off by default) tests the copied games in the background; results appear under "Tests".

**Files.** `src/core/test-run/card-test.ts` (find the game, check the id, read the file, run);
`game-system.ts` (which games, plain words; no node imports); `after-copy.ts` (one at a time, max 20);
`src/main/tools/game-test-run.ts` (action `test`); `game-importer.ts` (`copy` takes `testAfter`, action `testResults`);
`src/main/test-run-harness.ts`; `src/renderer/src/game-test/`; the buttons in `Games.tsx`, `ProblemsList.tsx`, the
importer's `tool.tsx`. Tests: `test-run-card`, `test-run-card-safety`, `test-run-after-copy`.

**Decisions.**
- Only `gb`/`gba` folders with `.gb`/`.gba` files. GBC, other consoles and zips get no link.
- The card is read, never written. The id must be in the card's list before a file is opened.
- The result gives the time of the last picture change, not a picture (the harness sends none).
- The text says "for the first 60 seconds" (the real run length), not the 30 in the issue's example.
- Tests start after the copy has answered, and do not take the busy flag.

**Not done or not tested.**
- Same recording on Mac and Windows (checklist #305).
- The importer tick was not clicked in the app (no file picker here). Problems list button not screenshotted.
- Help-level options; a warning before ejecting when a game clearly fails.
- 20 games take about 20 minutes in the background.
- The safety test's stand-in needs a shell: on Windows it runs only with the real harness.

**If this breaks, look at.** `gameFileLocation` in `card-test.ts` (id check, two-partition labels);
`plainWords` in `game-system.ts` (the words); `startTestsAfter` in `game-importer.ts` (the ids passed on).

**Checks.** tsc, build, the new tests, and 247 house tests pass. Real-harness tests use the harness whose checksum
matches (`dab639…`), via `RK_TEST_RUN_HARNESS`. Removing the `..` refusal made `test-run-card` fail; restored.

**Done when (#304).**
| Line | Result | Test |
|---|---|---|
| Free test game passes; hang found at the right time | Met (Linux, real harness) | `test-run-native`, `test-run-card-safety` |
| Same checkpoints on Mac, Windows, Linux | Not met: #305 | — |
| Crashing or hanging emulator can't crash or change the app | Met (real harness; stand-in on Linux/mac) | `test-run-card-safety` |
| Measured speeds in the docs | Already there | — |
