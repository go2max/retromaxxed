# 216: Share a save, with notes

## What it does
- **Share this save** (on a save's row in the Saves tab) writes one zip: `share.json` plus the save's own files under `save/`. It holds the console name, the game's title, the game file's size and checksum when the game is on the card, the save kind, every file's size and SHA-256, the person's own details and notes.
- **Add a save…** opens such a zip. It checks everything, then shows the details and notes first, then whether the game is on the card and whether its file matches. **Put on card…** keeps the save in the computer's copies and opens the Saves tab's own preview and put-back.
- **Add your note** writes a new zip with one more note at the end. Earlier notes and every save file stay as they were.
- **Export my save list…** writes a CSV (with a byte-order mark). The preview shows the exact text.

## Files
- `src/core/share-zip.ts`: zip writer and reader with limits. Refuses before unpacking when the claimed sizes are too big, and while unpacking when a file is bigger than it claims.
- `src/core/share-format.ts`: the share.json rules, plain-text checks for notes, title matching (accents and case ignored), CSV cells.
- `src/core/save-share.ts`: sharing, opening, adding notes, adding to the card, the CSV, the person's own details.
- `src/core/save-vault.ts`: two new functions only. `addImportedVersion` keeps a shared save as a vault version (no card write). `setSaveAbout` stores the person's details and notes on their save's record.
- `src/main/save-share.ts`, `src/main/saves.ts`, `src/preload/saves-api.ts`: handlers and bridge. The window sends ids and text only.
- `src/renderer/src/SaveShare.tsx`, `save-share.css`, `Saves.tsx`, `Report.tsx`: the panel.
- `test/save-share.test.ts`: 27 tests.

## Decisions and why
- Put-back goes through the existing restore: an imported save becomes a vault version first, then `planRestore`/`applyRestore`. That keeps the current save first and gives Undo for free. Nothing is written to the card until the person confirms.
- Game matching uses the console's display name (from `consoles.json`), not the folder name, and the title with accents removed. A tie is settled by checksum; if it still isn't one game, the add is refused.
- A different game file is shown before adding, and the add needs "Add anyway".
- The shared file's save names are renamed to the card's game name, keeping each file's ending.
- PSP saves: the card's own existing PSP save shows where saves go. With no PSP save on the card, or two places, the add is refused and the app says why.
- The app cannot prove who wrote a note. It says so once, when a file is opened.

## Not done or not tested
- Two folder names for one console (an alias table) does not exist, so that case is not handled.
- Versions from a shared file are never chosen automatically (keep, put back, share, newest good copy). Only a version the person picks is used. When the card really holds the shared save, the next keep adds it as the person's own version.
- The "Add a save…" file picker and the opened-file panel were not seen on screen (native dialog). The share preview and CSV preview were checked at 1080px light and 640px dark.
- The game-file checksum is only computed for games up to 64 MB.
- Undo after a replace is tested end to end (open, add, preview, put back, undo; card's save files byte-identical).

## If this breaks, look at
- Refused shared files: `openSharedFile` in `src/core/save-share.ts`, then `parseShareDoc` in `src/core/share-format.ts`.
- Zip errors: `readZip` in `src/core/share-zip.ts`.
- Save lands in the wrong place: `addSharedToCard` in `src/core/save-share.ts`.
