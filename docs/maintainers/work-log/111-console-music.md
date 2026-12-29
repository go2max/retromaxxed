# 111 Per-console menu music

## What it does
In the Menu music tool, a new "Each console" section lists the consoles on the card. For each one it shows:
- its folder: the game folder and, when it differs, the theme folder (for example pico-8/carts and bgmusic/pico-8);
- what plays, in plain words: its own music, music from its theme, "plays from the shared list", no music, or not known.
Tracks can be added to one console's folder (the "Add to" choice) or to the shared list. Tracks in a console's folder can be
set aside with a preview; History undoes it, as for the shared list.

## Files
- `data/console-themes.json`: game folder -> theme folder name. Copied from dArkOS's es_systems.cfg.rk3326.
- `src/core/menu-music.ts`: `consoleView` (what plays per console), `themeNameFor`, `checkTrack` and `readFolder` (shared by the
  shared list and console folders), `existingMusicNames` and `musicCardPath` now take a console folder.
- `src/main/tools/menu-music.ts`: actions `consoles`, `previewConsoleRemove`. Add and preview take an optional console number.
- `src/renderer/src/tools/menu-music/tool.tsx` and `tool.css`: the section, the "Add to" choice.
- `test/console-music.test.ts`: 23 tests.

## Decisions and why
- Theme folder names come from dArkOS's es_systems.cfg (the only copy here). ArkOS's list was not checked; its names may differ.
  The table says so. A console not in the table shows "not known" and its folder is never guessed.
- Theme music is found by counting .mp3 and .ogg files inside a theme folder. The theme XML tag that names music was not found
  in any source here, so "most likely" is used in the text.
- The "Only play system-specific music folder" switch is NOT added to data/handheld-settings.json: its exact name and values
  were not found in any source here (web41 scripts, the ES build files, the wiki). The screen says it is in Sound Settings,
  as the issue says, and that the name couldn't be confirmed.
- Nothing is claimed about the handheld: the screen says the computer can't see its system or settings.

## Not done or not tested
- Done-when 1 and 2 (a console's track plays when selected) need a real handheld. Only the card side is tested.
- The handheld's switch and its name are not checked. Nothing was run on ArkOS or dArkOS.
- Undo is the History undo of the set-aside, as for the shared list, not a button of its own.
- Not tested: a console with no music on screen (the test checks the rule, not the screen).
- Screens checked in the real app on the sample card: 1080px light and 640px dark, with and without theme music.

## If this breaks, look at
- Wrong folder or name shown: `themeNameFor` and `data/console-themes.json`.
- "Plays from the shared list" wrong: `consoleView` in `src/core/menu-music.ts`.
- An add going to the wrong folder: `consoleFolder` and `prepare` in `src/main/tools/menu-music.ts`.
- Removal from a console not listed: `previewConsoleRemove` in the same file.
