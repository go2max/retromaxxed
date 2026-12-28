# Issue 213: Handheld app works with games on a second card

- PR: #214 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `docs/handheld-helper.md`, `src/core/game-check.ts`, `src/core/handheld-types.ts`, `src/core/last-played.ts`, `src/core/play.ts`, `src/core/scan.ts`, `test/handheld-two-cards.test.ts`, `test/handheld-two-cards-desktop.test.ts`

## What it does
Tools and settings on the system card, games on a second card. The handheld helper finds the games folder on each run (`/roms2`, then `/roms`). It is used only when it is a real folder, holds a console, and is mounted.
Each game records its card in a `"root"` field, so the same path on two cards is two games. Old records have no field and mean the home card.
The desktop app keys records by card: a record for the other card matches only that card's partition, and shows a note when the computer does not have that card.

## Decisions and why
- Same path on two cards counts as two games.
- Missing `root` means the home card, so existing records keep working.
- Status text says where the settings and games are, so the person can see which card is used.

## Not done or not tested
- **Not tried on a real handheld.** Everything uses pretend folders, with the hooks and start-up script run in bash against a fake root.
- Tests: `test/handheld-two-cards.test.ts` (28), `test/handheld-two-cards-desktop.test.ts` (6).

## If this breaks, look at…
- Wrong folder picked on the handheld: `docs/handheld-helper.md` and the folder rules in `src/core/handheld-types.ts`.
- A game shows on the wrong card or twice: `src/core/scan.ts`, `src/core/play.ts`, `src/core/last-played.ts`.
- Run `test/handheld-two-cards.test.ts`.
