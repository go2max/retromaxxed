# 34: Add a theme from this computer

**What it does.** On Tools > Themes and video previews, pick a theme zip or folder on this computer. The app checks
it, shows what it would add, and copies it to `themes/<name>/` on the card as one change. One Undo removes exactly
those files. Nothing is downloaded or recommended. The curated, licence-checked list from the issue is not built.

**Files.**
- `src/core/theme-install.ts`: reads a zip or folder in full, decides (refusals, leave-outs, one theme, name), plans, copies.
- `src/core/theme-name.ts`: `isThemeName`, moved from `handheld.ts` (which re-exports it).
- `src/core/changes.ts`: `applyThemeFiles`, `themeRefusal`, and the "bulk" kind (`runBulkFiles`, `runUndoBulk`).
- `src/main/tools/theme-video.ts`, `src/renderer/src/tools/theme-video/tool.tsx` and `tool.css`: the add-a-theme section.
- `test/theme-install.test.ts`, `test/theme-bulk-kill.test.ts` (with `theme-bulk-harness.ts`, `theme-bulk-shared.ts`).

**Decisions.**
- A "bulk" change keeps its file list in its own file, `history/<id>.list`, written before the first byte. The record
  keeps only the list's SHA-256, count and bytes, so it stays small. Undo checks the list's SHA-256 first.
- Undo removes a listed file only while its size and CRC-32 match. Other files and folders are kept and named.
  Empty folders the change made are removed, deepest first.
- A missing, damaged, or out-of-folder list makes Undo refuse with a sentence, and removes nothing.
- An older version reads a record of a kind it does not know as unreadable, so it does not undo it.
- Limits: 10,000 files per theme. Other kinds of change keep their old limits (1,000 files for unpacks).
- Left out, not refused: `.git`, `.github`, programs and scripts. The notes say how many and name the first three.
  Still refused: links, unsafe names, password-protected and damaged archives.
- Zips are read with their own streaming code, so the 1,000-entry limit of the game unpack reader does not apply.

**Tested.** `test/theme-install.test.ts` (49): refusals and leave-outs, GitHub-shaped zip, zip bomb, changed zip,
full card, pulled card, cancel, same name, 5,000 tiny files added then undone to the identical card, damaged and
missing list, list naming a path outside the theme, unknown record kind, kept user file, kept changed file.
`test/theme-bulk-kill.test.ts`: 8 SIGKILLs during adds and undos; after each, files are whole or absent, and recovery
restores the card. Real app under xvfb: the left-out line shows for a zip with a script and a `.git` folder.

**Not done or not tested.** Not on a real handheld (#305). Not on Windows. The kill test found interrupted adds and
finished-but-not-undone changes; an undo killed part way is covered only by the same recovery path, not seen directly.

**If this breaks, look at.** `runBulkFiles`, `runUndoBulk`, `readBulkList` in `src/core/changes.ts`;
`inspectEntries` and `copyTheme` in `src/core/theme-install.ts`.
