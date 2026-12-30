# Work log: two readers, proof of separate cards (#370, part 4)

**Status:** the proof, the per-job re-check and their tests are done. The per-card queue, the password-window
wait, and the set-up page are NOT built (see Not done). Nothing is wired into the app yet.

## What it does
`src/core/two-readers.ts`:
- `provenSeparate(a, b, list)`: both cards are whole drives in ONE listing, each removable, with different ids,
  neither a part of or a view of the other, own partition devices (none missing or shared), no shared mount folder
  (case and separator ignored), and a known size. EQUAL SIZES ARE ALLOWED: the listing shows both.
- `snapshotCard(drive, head)` keeps id, size, partition layout and the head hash at job start.
- `stillSameCard(snapshot, now, headNow)`: checked before the password window and before the first erased byte.
  Pulled, id now another card, layout change, or a different head hash is a change. Any doubt is a change.

Files: `src/core/two-readers.ts`, `test/two-readers.test.ts` (20 tests), `test/two-cards-whole-chain.test.ts` (1 test,
two card files of equal size, one swapped mid-job).

## Decisions
- Sizes are not needed when both cards are in one listing. Sizes are only needed to tell a card looked at earlier from
  one looked at later, and the head hash covers that case.
- A same-size, same-layout swap is caught by the head hash alone (tested through `stillSameCard` and the whole-chain test).
- Nothing waits: a clash is refused at once, so there is no deadlock.

## Not done
- Per-card state and queue in `src/main/new-cards.ts`: still one queue and one saved state, so the games fill runs
  after the system write. Reason: the controller's single step and single queue must be split first. Not safe to rush.
- Password window: no second-job wait sentence yet. The whole-app claim still refuses a second job.
- Set-up page: no card list, no Swap, no per-card ERASE. No pictures.
- Not tested on a real reader or a hub with two cards on one connection.

## Tests run
House tests (card-writers, filling-in-fields, always-asked, help-coverage, help-word-links, theme-contrast,
temp-folders, tools-folder, handheld-screen-values, handheld-always-asked, guide-names), whole-chain, new-cards*,
card-locks, two-readers, two-cards-whole-chain: 25 files, 442 passed, 1 skipped. `tsc --noEmit` clean.
Mutation: removing the head-hash comparison fails 3 tests.

## If this breaks, look at
`provenSeparate` and `stillSameCard` in `src/core/two-readers.ts`. A wrong "separate" answer would let two writes
meet on one card.
