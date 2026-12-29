# 29: Make a card ready to be the games card

**What it does.** Formats one card you choose as one exFAT partition on an MBR table, named ROMS2 by default, and creates the console folders. Then the app checks the card again (listed, exFAT, name, folders, a test file written and read back). The card is "ready" only if that check passes. Otherwise it says "not ready", or "the format did not finish" with what state the card may be in.

**Files.** `src/core/flash/format-plan.ts` (name and folder rules, the exact commands), `format-job.ts` (job file), `format-helper.ts` (privileged work), `format.ts` (checks, launch, after-check), `src/main/format.ts` (handlers, one ledger entry), `src/renderer/src/format/FormatCardScreen.tsx`. Small changes: `platform.ts` (optional stdin), `helper.ts` (dispatches format jobs by `kind`), `job.ts` and `check.ts` (exported helpers), `Report.tsx`, `MoveEntry.tsx`, `App.tsx`, `preload`, `main/index.ts`. Tests: `test/format.test.ts`.

**Decisions.**
- Linux: `sfdisk --wipe always <disk>` with `label: dos` and `,,7` on stdin, then `partprobe`, then the new partition is listed and must be the expected one, then `mkfs.exfat -n <label> <partition>`. No shell.
- macOS: one `diskutil partitionDisk <diskN> 1 MBRFormat ExFAT <label> R`.
- Windows: one PowerShell script (base64): size, bus and system checks again, then clear, MBR, one partition, exFAT volume.
- Refused before any change: missing `sfdisk` or `mkfs.exfat`, a card that changed, a system card, a bad name.
- The name must be typed when the card holds files or its files can't be counted.
- Only removable, non-system drives are listed. The card the handheld came from is refused by size and layout, never by drive id.

**Ways this could erase the wrong disk, and what stops each.**
1. Card swapped after the check: the helper lists drives again right before the first change, and again after unmount. Test: "refuses a card swapped between the check and the format".
2. The system card: it is refused by size and partition layout, and when those can't tell, it is refused too. Tests in the first-look block.
3. A disk id that adds arguments: strict id patterns, and the Windows disk number is an integer. Tests.
4. A label that adds arguments or breaks the script: `[A-Z0-9_-]{1,11}`, no EASYROMS. Tests.
5. The partition is not the expected one: the helper checks the partition name before mkfs.
6. History can't undo a format. The screen says so before the card is picked.

**Not done or not tested.**
- Not tried on a real card, a real handheld, or on macOS or Windows. The Mac check reads "exFAT" from the partition type, which the Mac may report differently, so a Mac card is most likely shown "not ready" (a safe error).
- `sfdisk` and `mkfs.exfat` are not installed here, so no run on an image file. Nothing was installed.
- The "remembered" system card is not used for folders; only the card the screen was opened from.
- Windows keeps the drive letter Windows gives the new partition.
- The real-app run shows only the empty state: no removable card is plugged in here.
- The test file on the new card is removed after the check.

**Done when** (from the issue)
- Handheld mounts the new card and shows a game: needs a real handheld (listed in #305).
- System drive and TF1 are never formatted: met by tests.
- A card with files needs a second confirmation: met by tests.
- A failed format is reported, not shown as ready: met by tests.

**If this breaks, look at** `checkFormatTarget` in `format.ts`, `formatInHelper` in `format-helper.ts`, and `linuxSteps` / `windowsScript` in `format-plan.ts`.
