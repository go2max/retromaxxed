# 302: Indie games in the app

**What it does.** The library page lists indie games from the index (entries with `"kind": "game"`): title, console,
players, maker, licence, source link and state. Waiting games show only with the Indie tester switch (in Settings) on.
**Install…** shows a preview; only the second press writes the game into the console folder, through the change engine
(History, Undo). **Tell how it went** shows the words, then opens the library's tester form. The app sends nothing itself.

**Files.** `src/core/indie-library.ts`, `src/core/shared-library.ts`, `src/main/indie-library.ts`, `src/main/library.ts`,
`src/preload/library-api.ts`, `src/renderer/src/IndieGames.tsx`, `LibraryPage.tsx`, `Settings.tsx`, `library-page.css`,
`docs/maintainers/filling-in.md`, `scripts/walk/library.mjs`, tests `indie-library`, `indie-hidden`, `indie-open`.

**Decisions.**
- Install reuses `applyStreamedFiles`: no overwrite, and Undo removes only what is still unchanged. No separate remove.
- Three checks before writing: size, SHA-256, console header (`checkIndieFile`).
- Id = first 16 hex of the SHA-256, as for saves. File `files/<sha256>.<ending>`; the ending must be one the console uses.
- Card path built with "/" only, from the console folder and a cleaned title.
- Source-gone games have no install button. A copy already on the card stays.
- Hidden while `LIBRARY_REPO` is empty (`INDIE_OPEN` gates the page part and the Settings part).
- The handheld and its system are left for the tester to type: the app can't know them.
- Changing the switch sends an event, so the open games list reloads (the walk found this).

**Not done.**
- No Help entry (the help system has no gate for it yet) and no guide page.
- The form is `library/issue-template/mark.yml`; `test/library-both-sides.test.ts` compares its fields with what the app fills in.
- Not tried on a real handheld.
- A file that already exists is refused by the engine, but the message is the general one, not one that names the file.

**Tested.** Unit tests for rules and gates. `scripts/walk/library.mjs` builds the app with a made-up library address
(restored after the build), serves made-up files through `net.fetch`, and presses: switch, list, damaged entry counted,
install preview, byte-for-byte file, second install refused, Undo in History, tell preview, form address (recorded, not
opened), switch off. 20 checks pass.

**Done when (#302, app side).** Form to app to card with preview and Undo: met on the walk (made-up library). The
robot lines (damaged or commercial games, new versions, weekly check, removal) are on the library side, not here.

**If this breaks, look at.** `checkGame`, `gameShown`, `canInstall` in `src/core/indie-library.ts`; the order in
`indie:install` (`src/main/indie-library.ts`: setting, download, hash, header, then `applyStreamedFiles`); the two panels in
`IndieGames.tsx`. If the walk says "not found in time" for Settings, check `INDIE_OPEN` and `src/core/library-address.ts`.
