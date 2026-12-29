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

## Windows check on a virtual disk (added)

**What it does.** `.github/workflows/windows-disk.yml` runs `test/windows-disk.test.ts` on a GitHub Windows machine. It makes a 3 GB VHDX file in the temp folder, attaches it with diskpart, finds its disk number by the file's path, and runs the games-card script on that disk only. The file is detached and deleted after each check, even when a check fails.

**Changed.** `format-plan.ts`: the Windows script now (a) refuses offline or read-only disks, (b) falls back to diskpart `clean` when Clear-Disk refuses, (c) initialises only a RAW disk and checks the style after, (d) creates the partition with no drive letter and gives the letter last, so Explorer does not offer a format prompt, and (e) does not stop when no letter is free (prints NO-LETTER; the check afterwards then says "not mounted"). The bus line is exported as `WINDOWS_BUS_LINE` so the test can widen it in its copy only. `format.test.ts`: three tests on the script text.

**Decisions.** The shipped bus list is not changed: real cards stay USB, SD or MMC. A virtual disk reports its bus as a file-backed virtual disk, so the test widens the list for its own copy and checks the line is there exactly once.

**Not run.** Nothing in this note has run on Windows. Only the Linux unit tests and the type check were run here.

**Look at first on a real run.** (1) Does `Get-Disk` show the VHDX path in `Location`? If not, the test stops at "expected one disk". (2) Does `attach vdisk` after `create vdisk` work, or does diskpart need the second line removed? (3) What bus name does Windows print: `FileBackedVirtual` or `File Backed Virtual`? The test lists both. (4) Does Format-Volume on a partition with no letter work on your Windows version? (5) Real SD readers show as removable media, not as a file-backed disk. Clear-Disk may refuse removable media; the diskpart fallback covers that, but it is not proven on a reader.

**Done when, for this check.** Virtual disk: refused as shipped (test 1); widened, a used card is cleared, partitioned and formatted (test 2); the listing shows one exFAT ROMS2 with a letter on MBR (test 2); the check says ready (test 2); wrong size refused, nothing changed (test 3); a RAW disk works (test 4). Real reader: needs a real card on a Windows PC, not done.

**If this breaks, look at** `windowsScript` and `WINDOWS_BUS_LINE` in `format-plan.ts`, and `withCard` and `findDisk` in `test/windows-disk.test.ts`.
