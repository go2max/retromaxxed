# Work log: two card files at once (#370, part 5)

**Status:** the first line of #370 is done in the core and tested with two card files. The guided set-up
and the per-card queue in the app are NOT done. Nothing in the page changed, so there are no pictures.

## What it does
- `src/core/two-readers.ts`: `provenSeparate` decides when two cards may run at the same time. Changed here:
  two cards of the SAME size with weak marks (no volume id on a partition, see `src/core/card-mark.ts`) are
  now refused with `cannot-tell-apart`. Two strong marks with a shared volume id are refused the same way.
  `SERIAL_SENTENCE` is the plain sentence the page shows when they run one after the other.
- Same file: `snapshotCard` and `stillSameCard` re-check the card before the password window and before the
  first erased byte (id, sizes, partition devices, head hash).
- Tests: `test/two-readers.test.ts` (equal weak sizes refused, equal strong marks with different ids allowed,
  shared volume id refused), `test/two-cards-whole-chain.test.ts` (two card files of different sizes, card B
  swapped mid-job: only B stops; equal sizes with no volume ids refused with the sentence).

## Decisions
- Equal sizes are no longer proof of two cards. The earlier branch allowed them; the rule in #370 says they
  are done one after the other. Different sizes, or strong marks with different volume ids, still run together.
- The head hash stays the check for a swap of a same-size card.

## Not done (described, not built)
- Per-card queue and per-card state in `src/main/new-cards.ts` (one queue and one busy slot today). Needs
  the controller split before it is safe.
- Guided set-up in `src/core/new-cards.ts`: no card list, no Swap, no per-card ERASE tied to the card mark
  (`src/core/confirmed-card.ts`). Pictures not taken (page not changed).
- Password window sentence for a second job; quit sentence naming both cards; per-card Stop.
- Not tested on a real reader or a hub with two cards on one connection.

## Tests run
- `test/two-readers.test.ts`, `test/two-cards-whole-chain.test.ts`, `test/card-locks.test.ts`: 46 passed.
- House tests (11 files): 247 passed. New-cards, whole-chain, flash, fill (33 files): 525 passed, 2 skipped.
- `tsc --noEmit` clean; `npm run build` ok; `scripts/check-start.mjs` passes (needed a short TMPDIR:
  the Electron socket path is too long under the scratchpad work folder).
- Mutation: making the equal-size block a no-op fails 3 tests.

## If this breaks, look at
`provenSeparate` in `src/core/two-readers.ts`. A wrong "separate" answer would let two writes meet on one card.
