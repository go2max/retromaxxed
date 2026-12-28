# Issue 72: Check the card for errors (read-only half)

- PR: #203 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/card-errors.ts`, `src/core/drives.ts`, `src/core/types.ts`, `src/main/tools/card-errors.ts`, `src/renderer/src/tools/card-errors/tool.tsx`, `tool.css`, `test/card-errors.test.ts`, `test/card-errors-tool.test.ts`, `test/drives.test.ts`

## What it does
Tool **Check the card for errors**. Runs the OS checker on one FAT32 or exFAT partition, with no repair option. Answers: **No errors found**, **Errors found**, or **Could not check**.
- Windows: `chkdsk E:` with no `/f`, `/r`, `/x` or `/b`.
- Linux: `fsck.fat -n` (FAT32) or `fsck.exfat -n` (exFAT).
- macOS: left out. The `diskutil` output does not say clearly which result means errors, so the screen says so.

## Decisions and why
- Answers come from exit codes only. An unknown code is "could not check", never "no errors".
- The window sends a partition position, never a path or device name.
- The checker runs with an argument list, never a shell. Ten-minute limit and a Cancel button. Full output kept up to 1 MB behind "Show details".

## Not done or not tested
- **No real checker was run.** `fsck.fat` and `fsck.exfat` are not installed here; Windows not tested.
- Tests were written platform-neutral but ran on Linux only.
- macOS is not supported.

## If this breaks, look at…
- Wrong answer: exit-code mapping in `src/core/card-errors.ts`.
- Partition choice: `src/core/drives.ts`. Run `test/card-errors.test.ts`.
