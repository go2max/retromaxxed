# 111 Per-console menu music

## What it does
- Menu music tool, "Each console" section: each console on the card with its folder (game folder and theme folder when
  they differ) and what plays: its theme's music, its folder, the shared list, nothing, or not known.
- The switch "Only play system-specific music folder" (audio.persystem), with Turn on, Turn off, Give back the old value
  and Undo the last change. It is a setting line in settings.conf, applied by the handheld helper at each start.
- Tracks can be added to one console's folder or the shared list; set aside with a preview; History undoes it.

## Rules the rows follow (ArkOS's EmulationStation source; dArkOS may differ)
- Source: christianhaitian/EmulationStation-fcamod, es-core/src/AudioManager.cpp and Settings.cpp (master).
  audio.persystem is a bool, default false; a missing line means false.
- Setting on: the files directly in bgmusic plus the folder named exactly as the console's theme. One random pool.
- Setting off: every file in bgmusic and all its subfolders is one random pool; the console makes no difference.
- The theme's own music plays first when it names some (system view: sound "directory" or "bgsound"), else the folders.
- Rows assume the setting is on; the handheld's own value is not on the card.

## Files
- `data/console-themes.json`: game folder -> theme folder name, from dArkOS es_systems.cfg.rk3326.
- `data/handheld-settings.json`: the "sound" list with the switch (es, bool, audio.persystem).
- `handheld/payload/boot.sh`: an es key may contain a dot (only for es). `HELPER_VERSION` 0.2.0 -> 0.2.1 (reinstall needed).
- `src/core/themes.ts`: `analyseThemeSounds`, `readThemeXml` (theme music named in the system view).
- `src/core/menu-music.ts`: `consoleView`, `themeNameFor`, shared `readFolder`/`checkTrack`.
- `src/main/tools/menu-music.ts`: `consoles`, `systemMusic`, `setSystemMusic`, `previewConsoleRemove`.
- `src/renderer/src/tools/menu-music/tool.tsx` and `tool.css`: the section and the switch. Tests: `test/console-music*.test.ts`.

## Decisions and why
- The switch is written through saveSettings, like the theme choice (set. line). "Give back" removes the card's line, so the
  boot script restores what the handheld had before the app's first change (its journal). Undo is the value from before.
- The key has a dot, which the helper refused before. The helper now accepts dots for es keys only; version bumped.

## Not done or not tested
- Not tested on a real handheld (#305): the switch, the boot script's journal and undo, and what plays.
- The boot script's restore of a missing line is read, not run; the fake-card tests check the settings file only.
- Theme names come from dArkOS only; ArkOS's list was not checked.

## If this breaks, look at
- Wrong rows: `consoleView` in `src/core/menu-music.ts`. Theme music: `analyseThemeSounds` in `src/core/themes.ts`.
- The switch not saved or not refused: `setSystemMusic` in `src/main/tools/menu-music.ts`, `saveSettings` in `src/core/handheld.ts`.
- The helper refusing the key: `key)` section of `is_key_file`/validation in `handheld/payload/boot.sh`.

