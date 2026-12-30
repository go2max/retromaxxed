# 365: a copy of the old card the person already has

**What it does.** "Use a copy I already have" (set-up step 1) now opens the system's file dialog, in the main process, for a `.img` file. The window never gets the path. The file is checked read only, one sentence per check: a plain file (no link, folder or device), not packed (.xz, .gz, .zip: unpack first), readable, a whole number of 512-byte sectors, at least 1 MB, a partition table that parses with every partition inside the file (a cut-off copy names how much is missing), and a handheld's system (a start-up FAT partition the existing FAT reader can read). If the app made a good copy before, the page first offers "Use the copy from <date>", then "Choose another copy".

**Files.**
- `src/core/own-copy.ts` (new): `checkOwnCopy(file)`, the checks and the print of the file's table.
- `src/main/new-cards.ts`: `pickCopyFile` (dialog, .img only), the `choose-copy` / `copy-picked` events, `copyFileIsGood` (size, first MB, and modified time for an own copy), `CopyRef.own / madeOn / mtimeMs`, the own flag passed to the write, the look and the games fill.
- `src/core/flash/compose.ts`: the composed job has `ownCopy`. For an own copy there is no record beside it, so no gap list is read, and its source card id is empty (no drive).
- `src/core/fill-card.ts`, `src/core/look-copy.ts`: `ownCopy` option. No record is required, and no list file is written beside the copy.
- `src/core/new-cards.ts`: the page's two routes, the blank-card sentence, and the "I can't tell whether this copy was checked" reason.
- `src/renderer/src/new-cards/NewCardsPage.tsx`: the second route (`extraSide`).
- Guide `docs/guide/set-up-new-cards.md`, help `data/help/new-cards.json`.

**Decisions.**
- The print of an own copy has no labels: the partition table holds none, and the existing readers read labels only from a mounted card. sameCard() therefore compares sizes and file systems. The old card is still refused: isDifferentCard compares sizes, and judgeCard takes only an empty card for the system step.
- Source id is '' for an own copy. The composed job accepts an empty id only with `ownCopy: true`.
- The start-up check is "a FAT partition the FAT reader can read". It does not yet read boot.ini, because the FAT reader here lists only deleted files. So any FAT start-up partition passes; a stronger check is still to do.
- A blank card (no partitions) keeps its "can't tell" refusal. The sentence now says to format it as exFAT with the computer's own tool. The app has no format step for the system card (its own format runs only in the games step, after the card is accepted), so that is not offered.

**Tested.** test/new-cards-own-copy.test.ts (23 tests): a good copy; link; folder; packed by name and by bytes; gzip; not whole sectors; cut off (names 1 MB); no partition table; only games (no system); unreadable start-up; file untouched (bytes, size, modified time, folder listing); composed job from an own copy is valid and a non-own copy with no record is refused; fill from an own copy writes no file beside it; system card with a system refused after an own copy (also with print mismatch); blank card sentence; the own-copy reason; dialog cancelled changes nothing; a good copy leads to step 2; a refused file gives its sentence; restart keeps the copy, copyFileIsGood notices a change and a missing file; system card refused in the set-up. test/new-cards.test.ts: the page's routes. Break check: disabling the cut-off check makes two tests fail.

**Not tested.** The real file dialog (Electron, not driven). A whole practice write from an own copy (the composed write runs on the helper; only the job is tested). Windows and macOS file names and links. The start-up check's depth (see above). The unformatted card on a real reader.

**If this breaks, look at** `checkOwnCopy` in src/core/own-copy.ts (the sentences), `copyFileIsGood` in src/main/new-cards.ts (the modified-time check), and `ownCopy` in src/core/flash/compose.ts (the job's source id and gap list).
