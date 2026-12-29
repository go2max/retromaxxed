# 29: Make a card ready to be the games card

**What it does.** Formats one card as one exFAT partition on an MBR table, named ROMS2 by default, with the console folders. The card is "ready" only when a check afterwards passes (listed, one partition, exFAT, name, folders, a test file written and read back). Otherwise "not ready", or "did not finish" with the card state.

**Files.** `src/core/flash/format-plan.ts` (name rules, exact commands), `format-check.ts` (basic refusals), `format-look.ts` (system-card protection without the system card), `format-job.ts`, `format-helper.ts` (privileged work), `format.ts` (app side, after-check), `src/main/format.ts` (handlers, one ledger entry), `src/renderer/src/format/FormatCardScreen.tsx`. Small edits: `platform.ts` (stdin option), `helper.ts` (format jobs by `kind`), `job.ts`, `check.ts` (exports), `Report.tsx`, `MoveEntry.tsx`, `App.tsx`, preload, `main/index.ts`. Tests: `test/format.test.ts` (53 tests).

**Decisions.**
- Most people have one reader, so the system card is often not plugged in. Then a card is refused when it LOOKS like a system card: a BOOT, EMUELEC, EASYROMS, ROOT or ROOTFS label; a Linux file system; more than two partitions; boot.ini, extlinux or a .dtb at the top of a mounted partition.
- A card remembered as a system card (`my-cards`, kind system or both) is refused by fingerprint.
- An unreadable partition: refused, except no partitions, or one common-type (FAT, exFAT) partition, which needs the typed name.
- With the system card plugged in, it is still refused by size and layout, as before.
- The helper repeats the look from its own fresh listing. The first look reads files; the second (after unmount) checks labels, file systems and identity only.
- Hidden and system folders (System Volume Information, .Trashes, .fseventsd, .Spotlight-V100, dot names) are not files, so an empty card needs no typed name.
- Linux: sfdisk with `label: dos` and `,,7`, partprobe, then mkfs.exfat on the expected partition. Mac: diskutil partitionDisk ... ExFAT. Windows: one PowerShell script.
- Mac names come from the merged `fix-mac-format` branch (exFAT, FAT32, NTFS, Linux). The check compares exfat.
- Folders: the console folders remembered for system cards, else all known.

**Ways this could erase the wrong disk, and what stops each.**
1. Card swapped after the check: re-listed before the first change. Test: swapped card refused.
2. A system card with no system card plugged in: look rules, remembered fingerprints, helper repeats the look. Tests in "without the system card".
3. Disk id or label that adds arguments: strict patterns. Tests.
4. Partition not the expected one: checked before mkfs.
5. Removed history: format cannot be undone. Said on the screen first.

**Not done or not tested.**
- Not tried on real cards, a real handheld, real macOS or Windows. Mac names are from the other branch's tests only.
- sfdisk and mkfs.exfat are not installed here: no image-file run.
- Screenshots use fake cards by replacing the two IPC handlers in the running app (`work/29/fake-shots.mjs`). Not a real card reader.
- Remembered cards are read but not written by this flow.
- Windows keeps the letter Windows gives the new partition.

**Done when** (from the issue)
- Handheld mounts the new card and shows a game: needs a real handheld (#305).
- System drive and TF1 never formatted: met by tests.
- Card with files needs a second confirmation: met by tests.
- Failed format reported, not ready: met by tests.

**If this breaks, look at** `systemLook` and `decideFormat` in `format-look.ts`, `checkFormatTarget` in `format-check.ts`, `formatInHelper` in `format-helper.ts`, `linuxSteps` / `windowsScript` in `format-plan.ts`.
