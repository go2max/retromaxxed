# 44: Numeric prefix stripper (file names too)

**What it does.** The Tools tab's "Remove numbers from titles" tool now offers two choices. "Titles only" works as before. "File names too" also renames each ticked game's file (for example `001 - Name.zip` to `Name.zip`), and moves its saves and pictures with it, and updates its `gamelist.xml` entry. Each game is one change with its own Undo in History. Every game shows renamed, or left alone and why.

**Files.**
- `src/main/tools/numeric-prefixes.ts`: preview and apply for both modes; the per-game loop.
- `src/core/rename-plan.ts`: `nameFrom: 'number-prefix'` lets the name come from the file's own name. It is not a checksum match, and every other refusal still applies.
- `src/core/rename-game.ts`: passes `nameFrom` through.
- `src/core/changes.ts`: undo of a rename stops before moving any file when a list edit cannot go back.
- `src/renderer/src/tools/numeric-prefixes/tool.tsx` and `tool.css`: the choice and the per-game results.
- `test/numeric-prefixes-files.test.ts`: real folders, 200 games, card pulled halfway, stale preview, 10,000 games listed.

**Decisions.**
- The window sends ids and the mode only. The preview keeps a check per game in main memory, keyed by a preview id. Apply compares a fresh check with it. A difference in anything except the list's checksum stops that game.
- Titles are decided once per apply, from the names as they were checked. Renaming one game makes the folder look different to the title plan (fewer numbered names), so running that plan again per game would wrongly stop the rest.
- A name the card does not allow (such as `&`) is refused with the reason, not changed.
- Files mode checks at most 1,000 games per preview, because each check reads its folder.

**Not done or not tested.**
- Undo of a game from the middle works only after the games renamed after it are undone. Before that it is refused, and nothing moves. The list is shared, so a middle undo cannot be merged in.
- Two games that would get the same name: both are flagged only when both are in the list. A game with a plain name that matches is not shown as flagged.
- Sheets (`.cue`, `.gdi`, `.m3u`) and multi-file games are refused, not renamed.
- Real handheld check (RetroArch saves next to the game) is not done.

**If this breaks, look at** `applyFiles` in `src/main/tools/numeric-prefixes.ts` (the stale check and the per-game loop), `previewGameRename` in `src/core/rename-game.ts`, and `runUndoRename` in `src/core/changes.ts`.
