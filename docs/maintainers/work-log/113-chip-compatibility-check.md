# 113 Chip compatibility check

## What it does

- Says what chip a card's start-up files are for: RK3326 or PX30, a different chip, or unknown. Each answer comes with the file names it is based on.
- Mixed files (for two chips on one card) are unknown, never "different".
- The "Move to a new system" write step reads the chip of the handheld's own card (the old card). A different chip blocks the write in the main process. Unknown needs its own tick, checked in the main process too.

## Files

- `src/core/identify.ts`: `identifyChip` rewritten. Looks at every readable hardware file, not only the one in use.
- `src/core/check-up.ts`, `src/renderer/src/Report.tsx`: wording says "RK3326 or PX30".
- `src/main/move.ts`: `chipOfCard` reads the old card's start-up part without writing. `move:write` takes a fourth argument, the tick, and refuses on other-chip and on unknown without the tick.
- `src/main/move-state.ts`: `MoveView.handheld` carries the chip in words.
- `src/preload/index.ts`, `src/renderer/src/move/useMove.ts`, `text.ts`, `StepWrite.tsx`: pass the tick, show the chip, block the button.
- Tests: `test/chip-check.test.ts`, `test/move-chip-write.test.ts`. The write test replaces the flash engine and the drive list, so nothing can touch a real disk.

## Decisions

- A card with an RK3326 file in use and a spare file for another chip is now unknown. Before, the file in use won. The brief asks for mixed = unknown, and two old tests were changed to match.
- A blank new card never blocks. Only the old card's chip counts.
- Rufus writing is not blocked: the app does not write that card.

## Not done or not tested

- USB: no handheld-over-USB chip check exists, so nothing is said about a handheld plugged in over USB. Issue #10 covers USB.
- The write step was not screenshotted; only the card overview was.

## If this breaks, look at

- `identifyChip` in `src/core/identify.ts`: the answer for mixed or unreadable files.
- `chipOfCard` and the `move:write` handler in `src/main/move.ts`: a write that should be blocked, or the tick ignored.
