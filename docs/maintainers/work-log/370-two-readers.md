# Work log: two readers, proof of separate cards (#370, part 4)

**Status:** the proof and its tests are done. The guided set-up with two readers is NOT built (see Not done).

## What it does
`src/core/two-readers.ts` decides when two card jobs may run at once:
- `provenSeparate(a, b)`: only when both cards are in the computer now, with two different drive ids, their own partition
  devices (none shared, none missing), no shared mount folder (case and `\` or `/` ignored), and sizes that prove they
  differ (`isDifferentCard`). Same-size cards are never proven apart, so they run one after the other.
- `snapshotCard(drive)` keeps what a job started with; `stillSameCard(snapshot, now)` is checked before each step. A card
  pulled (`null`), or whose drive id now shows another size or layout, is a change, and the job stops.

Files: `src/core/two-readers.ts`, `test/two-readers.test.ts` (18 tests; fake cards are two files in a temp folder).
Job cases use `CardLocks`. Removing the `isDifferentCard` check fails 2 tests.

## Decisions
- Sizes and partition layout are the only card identity the app has (see `different-card.ts`), so a swap for another card of
  the same size and layout is NOT seen by `stillSameCard`. That case is left to the existing head-hash check in
  `new-cards.ts`. This is why the proof refuses same-size cards.
- Nothing waits: a clash is refused at once, so there is no deadlock.
- Nothing is wired into the app yet. With one reader or unproven cards, behaviour is unchanged.

## Tests (test/two-readers.test.ts)
- Proof: different sizes accepted; same size, same id, shared folder (any case or separator), missing or shared device,
  unknown size: refused.
- Still the same card: untouched matches; pulled is a change; id reused for another size is a change; layout change is a
  change; unknown partition size is never the same.
- Two jobs, two cards: both claims held; one pulled (A releases, B keeps its card); one stopped (A releases, B untouched);
  one fails (finally releases A, B untouched); drive id changes hands (A stops, B untouched, the new card is judged from
  its own facts); a second job on A is refused while A is held.
- Existing: card-locks, new-cards*, whole-chain: green (190 passed, 1 skipped as before).

## Not done
- The parallel run: the guided set-up (`src/main/new-cards.ts`) still takes the whole-app claim (`claimApp`) and runs one
  step at a time through one queue and one saved step. Running a fill and a system write side by side needs that queue and
  the saved state split per card. Not built; the two jobs stay one after the other.
- The set-up page: no reader-by-reader card list, no role swap, no per-card ERASE. Not built.
- Not tested on a real reader or a hub with two cards on one connection.

## If this breaks, look at
`provenSeparate` and `stillSameCard` in `src/core/two-readers.ts`. A wrong "separate" answer would let two writes meet on one
card: check the size rule first.
