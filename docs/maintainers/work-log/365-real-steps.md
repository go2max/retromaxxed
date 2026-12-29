# 365: real steps for "Set up my new cards" (copy, write, look)

**Status: the old card's copy, the system write, the look and the games card are done, and the old card is never written over. The speed of the NEW cards is measured and stored; the comparison with the old card shows nothing, because the old card is not measured here (see below).**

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

## The games card (step 2)
- Format: the app's own `formatGamesCard` (src/core/flash/format.ts), same checks and helper job, label `ROMS2`
  (`DEFAULT_GAMES_LABEL`), folders from the known consoles, the system card refused by its print. After the format the
  write gate's stored check for the card is forgotten (`afterFormat`, wired in index.ts).
- Fill: `copyGamesTo` in src/main/new-cards.ts, with the fill engine: a normal plan (tools and the handheld folder are
  not part of it), run twice, saves first, then the rest. Both runs are counted. Read back with `checkFilled` against
  every planned file. A game that differs is moved aside on the card by `setAsideRows` (never overwritten) and copied
  again on going on; a save that differs is not moved: the page says so.
- Going on after a stop or a pulled card: the card's print after the format is kept (`gamesPrint`, `gamesPending`).
  Going on skips the format and the ERASE, and the fill's own state skips the finished files.
- The Spotlight marker is written after the mount and BEFORE the games are copied (as the folder fill does), not after
  the read back as the brief's order said: a marker written later would let Spotlight index the card while it fills.
- Not copied is named in the page notice; saves that were not copied come first, as "SAVE NOT COPIED".
- Not done here: the ledger entry the format path writes (the games fill is not in the ledger yet); the page does not
  ask for the card's name, so a games card with files on it is refused by the format's own name rule (safe).

## Speed (step 3)
- `src/core/new-cards-speed.ts`: the app's own speed test (`runSpeedCheck` in src/core/card-speed.ts) on each NEW card,
  after its games (games card) or its look (system card), before the eject. Results go to `new-cards-speed/` in the
  app's data folder, not to the Tools store. A card that can't be measured fairly gets a sentence, never a number.
- The OLD card is not measured. The test writes a file first (the old card is never written), and its read numbers
  need a read that skips the cache, which macOS does not give and the helper does not do. So `compare` stays empty
  and the page shows nothing to compare. Not built: a read-only old-card measurement through the helper.
- Practice cards: "not measured" (they are files).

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
- Games (step 2): `test/new-cards-games-copy.test.ts` (5): saves and games across, tools and the handheld folder not, a
  damaged save named NOT copied, stop then going on copies no finished file again, a differing game moved aside and
  copied again, no record refused. `test/new-cards-main.test.ts`: stop while the games are copied, then going on
  without a second format; a card that is not the formatted one is refused; saves named first. Real-work: card not
  in the reader refused, resume with the card gone not formatted and nothing copied.
- Protections taken out once: resume formats again (the stop-then-go-on test fails).
- Speed (step 3): `test/new-cards-speed.test.ts` (3): measured on a folder with a 1 MB test, result stored, no test files
  left; a folder on this computer refused; a stop leaves nothing behind. Mutation: the computer-folder refusal removed,
  the test fails.
- Existing new-cards, practice, helper-job and copy tests pass (131 in the set).

## Not done
- Old-card speed (see Speed). The new cards' results are not shown on the page yet.
- Nothing has run on a real card, a Mac or Windows.
- Nothing has run on a real card, a Mac or Windows.

## If this breaks, look at
`systemWriteRefusal`, `isOldCardRefused` and `sameCard` in `src/main/new-cards.ts`; `copyOld` and `writeSystem` in
`makeRealWork`; `seenFor` for how cards are recognised. The look: `copyLookFromCopy` (src/core/look-copy.ts), then
`runLook` and `finishLook` in `src/main/new-cards.ts`; the plan's look mode is `walkCardCopy` in `src/core/fill-card.ts`.
The games: `makeRealWork.writeGames` and `copyGamesTo` in `src/main/new-cards.ts`; the resume rule in
`judgeCard` and the `start` case of `nextState` in `src/core/new-cards.ts`.
