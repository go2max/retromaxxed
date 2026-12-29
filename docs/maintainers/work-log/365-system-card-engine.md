# Issue 365: engine for "the same system on a bigger new card"

## What it does
Makes a new card from a checked copy of the old card's system part, a new table whose last partition fills the card,
and an empty exFAT volume. Also copies a whole card into one read-only file. No page or window code yet.

## Files
- `src/core/exfat-make.ts`: empty exFAT volume as sparse pieces.
- `src/core/system-part.ts`: MBR reader, table planner, typed refusals.
- `src/core/flash/compose.ts`, `compose-write.ts`, `compose-helper.ts`: composed job (version 2), writer, helper.
- `src/core/flash/gate.ts`: checks before the first change, moved out of helper-run.ts unchanged.
- `src/core/flash/copy-card.ts`, `copy-helper.ts`: whole-card copy into one file, read only.
- `src/core/flash/job.ts`, `helper.ts`, `write.ts`: routing by job kind; write helpers exported.
- Tests: `test/exfat-make`, `system-part`, `compose-write`, `compose-helper`, `copy-card`, `compose-e2e` (.test.ts).

## Decisions
- The helper never takes bytes from the job: it makes the table and exFAT pieces, and checks the copy's first MB
  and system part against hashes in the job.
- FAT and heap start on 4 MB boundaries of the card (mkfs.exfat uses 1 MB; both are valid).
- Up-case table comes from JavaScript's upper-case mapping, not from mkfs.exfat.
- Disk signature and boot code are kept; the games entry becomes type 7, end in "beyond CHS" form.
- Write order: zero the first MB, system part, exFAT pieces, read back, first MB last, read back.
- Copy: the record is written before the renames; the image is renamed only after the second read matched.

## Checked
- exfat-make: fsck.exfat -n clean at 1, 32, 58, 125, 512 GB; our checker "fine"; boot checksum; up-case decodes.
- 1 GB against mkfs.exfat 1.2.2 with dump.exfat: cluster 32 KB, label, root cluster 4 match.
- Made-up old card (FAT boot with files, ext4 from a folder, exFAT games) copied, written to a 2 GB sparse file:
  fsck.vfat, e2fsck -n, fsck.exfat -n clean; every boot and root file compared; system part byte for byte.
- Protections broken one at a time (is-source-card, job digest, read-back): a test fails each time; restored.
- Tools installed in the container: dosfstools 4.2 and mtools 4.0.43 (GPL-3.0-or-later, Debian/Ubuntu packages).

## Not done or not tested
- The games card (second card) is not in this engine. Only the system card.
- No Spotlight block, no saves or games taken from the file, no speed comparison.
- macOS and Windows not run: Linux with files only. No real card, no real full disk, no loop device.

## If this breaks, look at
`composeFor` and `writeComposedCard` (compose.ts, compose-write.ts); `planTarget` (system-part.ts) for offsets;
`makeExfatVolume` (exfat-make.ts); `copyCard` (copy-card.ts) for the copy.
