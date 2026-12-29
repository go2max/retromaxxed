# Issue 365: engine for "the same system on a bigger new card"

## What it does
Makes a new card from a checked copy of the old card's system part, a new table whose last partition fills the card,
and an empty exFAT volume. Also copies a whole card into one file, read only. No page or window code yet.

## Files
- `src/core/exfat-make.ts`: empty exFAT volume as sparse pieces.
- `src/core/system-part.ts`: MBR reader, table planner, typed refusals.
- `src/core/flash/compose.ts`, `compose-write.ts`, `compose-helper.ts`: composed job (version 2), writer, helper.
- `src/core/flash/gate.ts`: checks before the first change, moved out of helper-run.ts unchanged.
- `src/core/flash/copy-card.ts`, `copy-helper.ts`, `unmount.ts`: whole-card copy into one file, read only.
- `job.ts`, `helper.ts`, `write.ts`: routing by job kind; write helpers exported.
- Tests: `test/*` for each of the above; `composed-disk` runs only in the Mac and Windows workflows.

## Decisions
- The helper never takes bytes from the job: it makes the table and exFAT pieces, and checks the copy's first MB
  and system part against hashes in the job. A gap in the system part, or a missing record, refuses the job.
- Copy: unmount first with the same commands as prepareCard (no clear), copy, mount again after a stop or error.
  Busy: stop and say what uses it (fuser). Windows stops: unmounting there would clear the card.
- Copy with gaps only if chosen: 4 KB pieces, zeros for unreadable pieces, listed as "with gaps".
- Composed cards are always read back: a job with read-back off is refused.
- FAT and heap on 4 MB boundaries (mkfs.exfat uses 1 MB). Up-case table: JavaScript's upper-case mapping.

## Checked
- exfat-make: fsck.exfat -n clean at 1, 32, 58, 125, 512 GB, and over 1 and 3 GB of junk; our checker "fine".
- 1 GB against mkfs.exfat 1.2.2 (dump.exfat): cluster 32 KB, label, root cluster match.
- Made-up old card, junk-filled new card, 2 GB sparse file: fsck.vfat, e2fsck -n, fsck.exfat -n clean; every
  boot and root file compared; system part byte for byte.
- Copy: command list checked (unmount and remount only); gaps and their record tested.
- GitHub, on this branch (workflow_dispatch): Mac run 52557908676 and Windows run 52559275083, both success.
  Each writes the composed card to a disk the test attached, reads the games partition (diskutil
  verifyVolume / chkdsk), writes a file, ejects or dismounts.
- Protections broken one at a time (is-source-card, job digest, read-back): a test fails each time.
- Tools installed: dosfstools 4.2, mtools 4.0.43 (GPL-3.0-or-later, Debian/Ubuntu).

## Not done or not tested
- Not here: the games card (second card), a consumer for "with gaps" copies (`gapsTouching` exists),
  the Spotlight block, saves or games taken from the file, the speed comparison.
- No real card, no real full disk.
## If this breaks, look at
`composeFor` and `writeComposedCard` (compose.ts, compose-write.ts); `planTarget` (system-part.ts); `makeExfatVolume`
(exfat-make.ts); `copyCard` and `unmountForCopy` (copy-card.ts, unmount.ts).
