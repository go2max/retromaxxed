# Work log: settings place for the portable copy (#87)

**What it does.** Picks the folder where the app keeps its settings, history and small records (Electron's user data folder). The portable Windows copy uses a folder named "RK3326 Studio data" next to the app, so the folder still works after it is moved to another computer or drive letter. If that folder can't be written, the per-user folder is used and the window says so. If neither can be written, the app keeps working and says changes will last only until it is closed.

**Files.**
- `src/core/settings-place.ts`: the choice (`chooseSettingsPlace`), the write check (`canWriteFolder`), the three sentences.
- `src/main/settings-place.ts`: sets the folder before the single-instance lock; answers the note request.
- `src/main/index.ts`: calls `applySettingsPlace()` before the lock and `registerSettingsPlaceHandlers()` at start.
- `src/preload/index.ts`: `settingsPlace.note()`, fixed words only.
- `src/renderer/src/SettingsPlaceNote.tsx`, `App.tsx` (grouped with the "Early version" line), `styles.css` (`.side-about`, `.settings-place-note`).
- `test/settings-place.test.ts`: temp folders, a moved folder, a blocked folder.

**Decisions and why.**
- The folder is chosen from `PORTABLE_EXECUTABLE_DIR`, which the portable launcher sets. Mac and installed copies don't set it, so they keep the per-user folder.
- Writability is checked by writing and removing a test file. Read-only flags don't mean much on Windows.
- The note is shown in the side panel, next to "Early version", so the top bar stays uncrowded at 640px.
- Backups stay in Documents (`src/main/index.ts`, the Backups folder). They were not moved in this change.

**Not done or not tested.**
- Not run on Windows or a real handheld. The portable folder move was tested with temp folders only.
- The portable build itself, the download formats, and the unsigned-app page are not part of this change (see the issue and #93).
- When neither folder can be written, saves fail in the same way they always did. Each writer's own error handling was not re-checked.

**If this breaks, look at.**
- `chooseSettingsPlace` in `src/core/settings-place.ts`.
- `applySettingsPlace` in `src/main/settings-place.ts`: it must run before `requestSingleInstanceLock`.
- The note: `settingsPlace:note` in the preload and `SettingsPlaceNote.tsx`.
