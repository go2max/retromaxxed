# Where to look when…

Each entry names the file that does the work and the test that covers it. Start with the test: if it still passes, the rule is probably fine and the input is different from what the test uses.

## A card isn't recognised
- Card safety rules (which drives count as a card): `src/core/safety.ts` (`checkDrive`). Test: `test/drives.test.ts`.
- Drive list and sizes: `src/core/drives.ts`. Test: `test/drives.test.ts`.
- What kind of card it is (system, games, handheld): `src/core/identify.ts`.
- A second games card is refused: `src/core/games-card.ts`. Test: `test/games-card.test.ts`.

## A write is refused or fails
- Refusals come from `checkDrive` in `src/core/safety.ts`. A card that changed since the preview is refused on purpose.
- Writing a card image: `src/core/flash/check.ts`. Test: `test/flash.test.ts`.
- Changes and their checks: `src/core/changes.ts`. Test: `test/changes.test.ts`.
- A copy that stopped part way: bring-over, `src/core/bring-over.ts`. Test: `test/bring-over.test.ts`.

## Undo doesn't work
- Undo records and the History list: `src/core/changes.ts`, `src/core/ledger.ts`, `src/renderer/src/History.tsx`.
- Check the record was written before the rename. Test: `test/changes.test.ts` (undo gives identical files).
- A favourite cleared by Favorites comes back on reopen; it is not reported once its change is undone (`src/core/favorites.ts`, `test/favorites.test.ts`).

## Saves or play time look wrong
- Why a save did not stick: `src/core/why-no-save.ts`. Test: `test/why-no-save.test.ts`.
- Last played and play time: `src/core/last-played.ts`. Test: `test/last-played.test.ts`.
- Two cards: records are keyed by card (`root` field). `src/core/last-played.ts`, `src/core/play.ts`. Test: `test/handheld-two-cards-desktop.test.ts`.
- Saves live in the console's own folder. PSP saves are in `psp/ppsspp/PSP/SAVEDATA`; see `src/core/saves.ts`.

## The handheld app does nothing
- Setup and the start-up script: `docs/handheld-helper.md`. Test: `test/handheld-script.test.ts`.
- Games folder on the second card (`/roms2`, then `/roms`): `src/core/handheld-types.ts`. Test: `test/handheld-two-cards.test.ts`.
- What the app puts on the card, and Remove: `src/core/handheld.ts`, `handheld/app.sh`. Test: `test/handheld.test.ts`.
- Tags are not read by the handheld yet (issue 103).

## A download doesn't start
- Packaging steps: `scripts/after-pack.cjs`. The Package workflow is `.github/workflows/package.yml`.
- Unsigned app warnings and how to get past them: `docs/run-the-app.md`.
- Self-check that the packaged app starts: `src/main/self-check.ts` and `scripts/check-self-report.cjs`.
- Downloads are kept 14 days, so an old run may have expired.

## A check fails on GitHub
- **Busy machines.** Timing limits can fail on a loaded runner. The 10,000-game tests assert a loose limit (for example the 5-second check in `test/numeric-prefixes.test.ts`), so a slow run is not automatically a logic bug. Re-run the job once before changing code.
- **Mac machines.** GitHub often has none free, so the Mac job waits for hours or ends as "cancelled". That is not a failure: run it again later. The check matrix runs on macOS too (`.github/workflows/check.yml`). Card error checks are not offered on macOS (`src/core/card-errors.ts`; test `test/card-errors.test.ts`). A Mac-only failure usually means a symlink or path rule; look at the test named in the log.
- **Skipped tests.** Tests that need a normal user (root can read locked folders) skip under root. Example: `test/portmaster-check.test.ts`. A skip is visible in the log, not a pass.
- **GitGuardian false alarm.** GitGuardian may flag a made-up system file path used as test input in `test/handheld-script.test.ts` and `test/artwork.test.ts`. These are pretend strings that check the app refuses them; no real file is read or written and no secret is involved. Mark it as a false positive; do not change the test.
