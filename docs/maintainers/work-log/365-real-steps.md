# 365: real steps for "Set up my new cards" (copy, write, look)

**Status: the old card's copy and the system write go through the privileged helper, and the old card is never written over. The look, the games card and the speed comparison are not built yet.**

## What it does now
- **Copy of the old card** (`copyOld` in `src/main/new-cards.ts`): a copy job for the copy helper (`writeCopyJob`,
  `runHelperJob`). The helper unmounts, copies, checks, mounts again and reports which mounts failed. The app only
  reads the copy file afterwards (its first MB, for the record).
- **System write**: the composed job, as before, with `sourceCard` = the old card as it was seen when it was copied
  (saved with the steps as `copy.source`). Before any helper starts, `systemWriteRefusal` applies the old-card rule
  and the flash rules (`checkFlash`).
- **Recognising cards again without reading the raw card**: no head hash of the card any more. A card is the old card
  when its size and partition table (label, file system, size) match the record (`sameCard`). The system card is
  recognised the same way, from the OS listing after the write (`systemPrint`). Ids are not compared.
  Reason: reading the raw card needs the system's permission, which the app does not have on a Mac.
- A partition the copy could not mount again is named on the page, whatever the outcome.

## Decisions
- Old-card rule: refused when the size and partitions match, or when the card cannot be told apart from it (same size,
  and a list that proves nothing). Same as `isDifferentCard` in `src/core/flash/check.ts`.
- Practice cards use only the old-card rule (their ids are not device ids, so `checkFlash` would refuse them).
- `RealDeps.writesEnabled` exists for the tests only. The app does not pass it, so `NEW_CARDS_WRITES_ENABLED` decides.
- Tokens are 32 random bytes (the job check wants 64 hex characters; the old code used 12 and would have been refused).

## Tests
- `test/new-cards-real-work.test.ts` (11): old card under the same id refused with no helper started and the copy
  unchanged; blank card of the same size refused; other card allowed; copy through the helper; pulled, stopped,
  in use, declined, remount named; switch off starts nothing.
- Protections taken out once: the old-card guard (3 tests fail) and the helper call in `copyOld` (6 tests fail).
- Existing new-cards, practice, helper-job and copy tests pass (131 in the set).

## Not done
- Copy look, games card, speed comparison (see the later sections when added).
- Nothing has run on a real card, a Mac or Windows.

## If this breaks, look at
`systemWriteRefusal`, `isOldCardRefused` and `sameCard` in `src/main/new-cards.ts`; `copyOld` and `writeSystem` in
`makeRealWork`; `seenFor` for how cards are recognised.
