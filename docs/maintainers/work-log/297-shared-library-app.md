# 297: Shared saves library in the app

**What it does.** Adds the app side of the community library. In the Saves tab, "Browse the shared saves library…" opens a page that lists what the library accepted (console, game, emulator, progress, size, date), with search by text. Taking a save downloads it, checks its size and SHA-256 against the list, runs the normal shared-save checks, and opens the same preview as "Add a save…". Before "Share this save" writes a file, the app looks the save up in the library's status and says in one sentence what is known. "My submissions" lists what this computer sent, with each status. "Report this save" opens a prefilled GitHub form in the browser.

**The library is not open yet.** `LIBRARY_REPO` in `src/core/shared-library.ts` is empty. With it empty no request is made, the page says "The shared library isn't open yet.", and the share check lets the share go on as before.

**Files.**
- `src/core/shared-library.ts` (new): address, limits, parsing of index, removed list and status (and split shards), plain-text cleaning, identity (same as the robot), sentences, safe reads and downloads.
- `src/core/shared-submissions.ts` (new): My submissions list in the app data folder; a damaged list is renamed aside.
- `src/core/app-update.ts`: `readChecked` and `isAllowedUrl` take an optional host list. Default unchanged, so the update check's hosts do not change.
- `src/main/library.ts` (new), `src/main/saves.ts` (one line), `src/preload/library-api.ts` (new), `src/preload/index.ts` (one line).
- `src/renderer/src/LibraryPage.tsx`, `library-page.css`, `library-check.ts` (new); `Saves.tsx` and `SaveShare.tsx` (page toggle; check before writing).
- `test/shared-library.test.ts`: 45 tests with a fake server.

**Decisions.**
- Only "not seen" lets the share write go on. Offline or unreadable is "couldn't check", which stops the write. No library open is treated as "nothing to check against", so sharing still works before the library exists. Owner to confirm.
- Identity lookup uses the save identity (folder plus sorted save-file hashes), because the zip bytes differ from the robot's rebuilt zip. The file's own SHA-256 is kept in My submissions.
- Taking a save uses the existing preview and "Put on card…" (copy of the current save, Undo). Nothing is written to the card by the download.
- The page goes online when opened (the person asked for it) and on Refresh. Nothing runs in the background.
- Notes are not in `index.json`, so the list does not show one. The note is in the file and shows after taking it.

**Not done or not tested.**
- No real repository, so no live download, no real status, no real GitHub form. The report form's template (`report-save.yml`) does not exist yet.
- Screenshots show the real app with the library closed (the only state the real app can show). Lists with items and every status were tested with the unit tests, not on screen.
- "Taking" a save and its undo rely on the existing Saves tab path; no new end-to-end test was added for them.
- Issue number in My submissions is always empty: the share step does not know it.

**Done when (app side).**
| Line | State |
|---|---|
| Shared save shows in another person's search, works after import | Needs the real repository |
| Same file sent twice listed once | Met: `My submissions` test |
| Game, script, state, wrong size, known test virus refused with a reason | Robot side (`library/`); the app shows the reason |
| Removed item disappears at next refresh | Met: removed-list test |
| With no internet, the rest of the app works | Met for the page (only share is held) |

**If this breaks, look at.** `checkBeforeShare` and `knownState` in `src/core/shared-library.ts` (what each status says), `downloadItem` there (the hash and size check), and `library:take` in `src/main/library.ts` (the file type and console checks).
