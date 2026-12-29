# 365: real steps for "Set up my new cards" (copy, write, look)

**Status: the old card's copy, the system write and the look go through the helper or the checked copy, and the old card is never written over. The games card and the speed comparison are not built yet.**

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

## The look (step 1)
- `src/core/look-copy.ts` copies from the checked copy, onto the new card's games part (its last partition, mounted
  again): `tools`, `bios`, `themes` and four settings files of the handheld folder (`LOOK_STUDIO_FILES` in
  `fill-card.ts`: settings.conf, themes.conf, screen-effects.txt, help-level.txt). Games are never part of it.
- Tools come only from this step (`includeTools: true`, passed by `copyLook`). A normal fill still leaves them out.
- The handheld folder's other files are never copied from the old card: `state/`, `games.jsonl`, `worked.txt`,
  `wifi-check.txt`, `ssh-*.txt`, `handheld-changes.txt`, `install-problem.txt`, `helper.json`, temp files and the
  archive. They are the old card's history and records. The handheld app itself (`handheld/app.sh`, its scripts)
  is NOT put on the card here: the owner's rule asks first ("Yes, add it / See it on GitHub / Not now"), and that
  question is for the page, not this step.
- Read back: every planned file is checked against its stored SHA-256 (`checkFilled`); a planned file that is not
  there or differs fails the look. Themes: when the old copy had any (even a damaged one), the new card without a
  fine theme file is `missing-themes`, and is not called ready.
- A stop during the look keeps the system card (`lookPending`). Going on copies the look only: the card is recognised
  as our own system card (`systemPrint`) and is not written again.
- The look's notes name every file it did not take (`notCopied`), shown in the page notice.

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
- Protections taken out once: the old-card guard (3 tests fail), the helper call in `copyOld` (6 tests fail), the tools
  gate (1 test fails), the damaged-theme rule (1 test fails).
- `test/look-copy.test.ts` (9): tools/BIOS/themes/settings come across, games and history do not, every left-out file named,
  tools only when asked, damaged theme gives missing-themes, no themes is fine, damaged tool named, stop then going on
  copies only the rest, cut copy not called done, gone card refused.
- Switch-off and not-mounted cases in `test/new-cards-real-work.test.ts`; stop-then-resume of the look in `test/new-cards-main.test.ts`.
- Existing new-cards, practice, helper-job and copy tests pass (131 in the set).

## Not done
- Games card, speed comparison (see the later sections when added).
- Nothing has run on a real card, a Mac or Windows.

## If this breaks, look at
`systemWriteRefusal`, `isOldCardRefused` and `sameCard` in `src/main/new-cards.ts`; `copyOld` and `writeSystem` in
`makeRealWork`; `seenFor` for how cards are recognised. The look: `copyLookFromCopy` (src/core/look-copy.ts), then
`runLook` and `finishLook` in `src/main/new-cards.ts`; the plan's look mode is `walkCardCopy` in `src/core/fill-card.ts`.
