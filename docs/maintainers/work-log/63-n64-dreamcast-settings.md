# Work log: N64 and Dreamcast settings (#63)

**What it does.** Adds two standalone N64 (Mupen64Plus) settings and three standalone Dreamcast (Flycast) settings to the Handheld tab's "Emulator settings" list. The handheld's start-up script changes only those keys, inside their sections, in `mupen64plus.cfg` and Flycast's `emu.cfg`. It journals the original line first; Remove puts it back.

**Files.**
- `data/handheld-settings.json`: new `n64` and `dreamcast` lists (existing text unchanged).
- `src/core/handheld-catalogue.ts`: new files `mupen64plus` and `flycast`; section names may have a hyphen (`Video-Rice`); ini keys may have a dot (`rend.Resolution`); `N64_SETTINGS`, `DREAMCAST_SETTINGS`, `EVERY_SETTING`.
- `src/core/handheld.ts`, `src/renderer/src/handheld/HandheldTab.tsx`: use `EVERY_SETTING`.
- `handheld/payload/boot.sh`: the two file paths, `emulator_busy`, `emulator_name`, the ini key and section checks, the running checks in undo.
- `test/handheld-n64-dreamcast.test.ts`: 11 tests on made-up files shaped like the real ones.

**Decisions and why.**
- Sources (shallow clones, checked on 2026-12-28): dArkOS `christianhaitian/dArkOS` (`mupen64plus/scripts/n64.sh`, `build_mupen64plussa.sh` copies `configs/<unit>/mupen64plus.cfg` to `/home/ark/.config/mupen64plus/`; `flycast/config/emu.cfg` copied by `build_flycastsa.sh` to `/home/ark/.config/flycast/`; `scripts/dreamcast.sh`-style launch passes only the game path). dArkOSRE `southoz/dArkOSRE-R36` (`files/ROOTFS/home/ark/.config/mupen64plus/mupen64plus.cfg`, same path). Plugin code: `mupen64plus/mupen64plus-video-rice` (`src/Config.cpp`: section `Video-Rice`, `SkipFrame`), `mupen64plus/mupen64plus-video-glide64mk2` (`src/Glide64/Main.cpp`: `maxframeskip` read from `Video-Glide64mk2`), `flyinghead/flycast` (`core/cfg/option.cpp`: `rend.Resolution`, `pvr.AutoSkipFrame`, `rend.ModifierVolumes`, all in section `config`).
- Left out, because the launch script passes them on the command line and the file would not matter: N64 `ScreenWidth`/`ScreenHeight` (`--resolution`), GLideN64 `ThreadedVideo` (`--set`), Glide64 `aspect` (`--set`).
- Only two N64 settings: the other keys that look like speed settings were not confirmed in a source.
- Flycast booleans are `yes`/`no`, as its `emu.cfg` writes them (`core/cfg/ini.cpp` accepts both). Mupen's are `True`/`False`, written by the script as before.
- Nothing is written while the emulator runs (`pgrep -x mupen64plus`, `pgrep -x flycast`). Both programs save their whole config on exit, so a write during a run would be lost.
- `ALL_SETTINGS` keeps its old meaning (RetroArch + PSP) because an existing PSP test pins it. The new full list is `EVERY_SETTING`.

**Not done or not tested.**
- Not tried on a real handheld. No frame rate was measured, and no speed is promised.
- RetroArch core options (`retroarch-core-options.cfg`) for N64 and Dreamcast are not used. The Dreamcast launcher also uses retrorun, whose config was not covered. The source is linked in the decisions above, so a later issue can add them.
- ArkOS paths are not checked (its source did not download here).
- The PSP test `has the four PSP settings…` already fails on HEAD (its RetroArch id list predates #66). Not changed here.

**If this breaks, look at.**
- `edit_ini_key` and `ini_key_line` in `handheld/payload/boot.sh` (the section test, now with hyphens).
- `allowed_entry` (`key` case): the dot rule for ini keys, and the file list.
- `emulator_busy` and the undo running checks: a stale process name would block writes.
- `test/handheld-n64-dreamcast.test.ts`: run it alone to see which case fails.
