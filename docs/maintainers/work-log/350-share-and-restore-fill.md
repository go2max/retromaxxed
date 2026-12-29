# 350: Fill in the game for shared saves, and the newer copy when putting saves back

**What it does.** "Shared saves" (Saves tab) shows the game on the card a shared save goes to. One game with the same name is filled in, with its reason and a **Change** button; "Let me decide" shows the list open. **Change** lists every game of that console and checks the picked one again. "Putting saves back" (Backup tab) says which games partition each backup's saves go to, with a reason, and shows both copies' dates when the card has a copy, with the clock warning. Nothing is ticked for the person there.

**Files.** `src/core/save-share.ts` (game lookup, `checkPickedGame`, candidates), `src/core/backup-restore.ts` (partition reasons, `pick`, `newerVerdict`, `copies`), `src/main/save-share.ts` (`saves:share-check`, game number on add), `src/main/saves.ts`, `src/preload/saves-api.ts`, `src/renderer/src/SaveShare.tsx`, `LibraryPage.tsx` (same panel), `BackupRestore.tsx`, `Backup.tsx` (panel keyed per card and backup), `styles.css` (Change link; wrap in restore rows), `docs/maintainers/filling-in.md`. Tests: `test/save-share.test.ts`, `test/backup-restore.test.ts`.

**Decisions.** The window sends a number (the place in the list the file was opened with), never a path. Every apply looks the game up again. Restore asks about any save whose card copy has a date, because a handheld date with no clock proof can't be trusted (save-fill rule). So those saves start unticked. This changes the old default, where an older card copy was ticked.

**Not done or not tested.** The format rule and the copy-name rule are not on these pages. Partition Change is hidden on a card with one games partition, and is tested only with two in a test. The app run used the sample card (one partition, 44 GBA games). Screen readers not tested. Real handheld not tested.

**PR text (not opened).** What: the two pages above. Tested: 41 share and 26 restore tests (mutation: the re-check removed, one test failed); real app, both ways, light 1080 and dark 640, shots checked. Done when, for these two pages: fields listed in filling-in.md met; "Let me decide" shows every choice met; tests for filled, asked, damaged and changed met. "Folder of mixed games lands in the right places" not met here (not these pages).

**If this breaks, look at.** The game lookup: `pickCardGame` and `checkPickedGame` in `src/core/save-share.ts`. The newer-copy verdict: `newerVerdict` in `src/core/backup-restore.ts`. Change not working: `GameChoice` in `SaveShare.tsx`, `MappingLine` in `BackupRestore.tsx`.
