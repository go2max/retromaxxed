# #2 DTB file list on the Hardware files tab

**What it does.** When a card is read, the Hardware files tab lists every `.dtb` file on the start-up (BOOT) partition, one line each, with its size and the date it last changed. A file that can't be used says so on its line: empty, too large, damaged or cut off, not a hardware file, or couldn't be read. Details (closed by default) show what the file describes, what it is made for, and its whole-file SHA-256 with a Copy button. "Check again" reads the card again. The tab also lists `.orig`, `.tony`, `boot.ini` and `.dtb` files in sub-folders under "Other files on BOOT", for reference only.

**Files.**
- `src/core/types.ts`: `DtbFile` gets `modified` and `problem`. `CardReport` gets `otherFiles`. New `DtbProblem` and `BootOtherFile` types.
- `src/core/scan.ts`: `scanBoot` works out the problem for each file and lists the other files. `scanCard` passes them on.
- `src/renderer/src/Report.tsx`: the Hardware files tab (`HardwareFiles`, `DtbRow`, `CopyButton`).
- `src/renderer/src/styles.css`: a few `.hw-*` rules at the end of the Hardware files block.
- `test/scan.test.ts`: new block "hardware files on BOOT". Other tests only had their fixtures updated for the new fields.

**Decisions.**
- Recognition is unchanged. `dtbs` still holds only the root `.dtb` files, so the chip, screen, clone and black-screen checks see the same input. The `.orig`, `.tony`, `boot.ini` and sub-folder files go to `otherFiles` and are never used for recognition.
- `sha256` is still set exactly as before (every file that could be read). `bring-over.ts` and `black-screen.ts` compare it, so it was not changed. The window only shows a fingerprint for files that read as hardware files.
- `readable` keeps its old meaning. `problem` is the new, more exact reason.
- Files over 4 MB say "Too large", not "Couldn't be read".
- Sub-folders are looked into 4 levels deep, at most 500 files, links not followed, `._` files skipped.
- Check again on the sample card re-opens the sample (the sample is not a real drive).

**Not done.**
- The list of known hardware (SHA-256 lookup, `dtb-signatures.json`): left for the other branch, as asked.
- Checking .dtb files in sub-folders for recognition: deliberately not done.
- Not tried on a real card or a real handheld. The screenshots used a sample card with 33 extra test files.

**Tested.** tsc passes. The DTB, scan, identify, black-screen, report-text, systems, check-up and hardware-compare tests pass. Mutation check: making empty files read as fine fails the new "says why" test. Screenshots: 1080px light and 640px dark, with 33 files; Details open; no sideways scroll.

**If this breaks, look at.** `problemOf` and `otherBootFiles` in `src/core/scan.ts`; `DtbRow` and `HardwareFiles` in `src/renderer/src/Report.tsx`. If a card shows "No DTB found" while a file is there, check `isDtb` (case, `._` names) and the boot partition choice in `findBootPartition`.

## #3 Known-file check on the same tab

**What it does.** Each readable file is checked against the community list (`data/dtb-signatures.json`) by its SHA-256, in the main process, through the Hardware tool's `screenFiles` action. The line says "Known: <device>" or "Not in the list". Details list every match with screen, system, name in the source, source link and who checked it. A damaged list is shown as "couldn't be read", never as "Not in the list".

**Decisions.**
- Reused the existing lookup (`lookupBytes`) and `screenFiles` instead of a second one. Added `matches` to its lines.
- The list format rejects a hash listed twice, so one file can only show one device today. The window already takes a list, so several devices will show once the format allows it. Not changed here.
- The real list is still empty, so the tests use a made-up table in the test file, never `data/`.

**Not done.** Several devices for one hash (see above). Screenshots show "Not in the list" only; the "Known" line was checked in tests, not on screen.

**If this breaks, look at.** `screenFileStatuses` in `src/main/tools/hardware-compare.ts`; the `DtbRow` match line in `src/renderer/src/Report.tsx`; tests in `test/dtb-signatures.test.ts` (block "lookup in the main process").

**Also in this round.** Folders on BOOT that couldn't be listed are named in one plain note on the card report.
