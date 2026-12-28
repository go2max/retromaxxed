# Work log: PSP settings for PPSSPP (#62)

**What it does.** Adds four PPSSPP settings to the Handheld tab's "Emulator settings" list: frame skipping, screen size (rendering resolution), automatic frame skipping, and skip buffer effects. The handheld's start-up script changes only those keys, in the `[Graphics]` section of PPSSPP's `ppsspp.ini` and `ppsspp.ini.sdl`, on whichever games card has them. It writes the original line to the undo list first, and Remove puts it back.

**Files.**
- `data/handheld-settings.json`: new `psp` list with the four settings (file `ppsspp`, style `ini`, a section).
- `src/core/handheld-catalogue.ts`: `ini` style and `section`; `PSP_SETTINGS`, `ALL_SETTINGS`; `settingById` searches both lists.
- `src/core/handheld.ts`: the table and the settings lines use `ALL_SETTINGS`; an ini row's style is `ini:<Section>`.
- `src/renderer/src/handheld/HandheldTab.tsx`: shows `ALL_SETTINGS`.
- `handheld/payload/boot.sh`: `ini_key_line`, `edit_ini_key` (one awk program, section-aware), `ini_file_ok`, `ppsspp_running`, `any_plain_file`, the `ppsspp` case in `setting_files`, and the checks in the journal and undo code.
- `test/handheld-ppsspp.test.ts`: new tests on a made-up ini shaped like PPSSPP's.

**Decisions and why.**
- The PSP settings are a second list in the same JSON file, not added to the first. The existing test pins that list to four entries and to the file names `retroarch` and `es_settings`. To keep those tests unchanged, the PSP list sits beside it. If you would rather have one list, the tests need changing.
- Both `ppsspp.ini` and `ppsspp.ini.sdl` are changed. In dArkOS's launcher (`ppsspp/ppsspp.sh` in the dArkOS source), the `.sdl` file is copied over `.ini` before each game and back after. Changing only `.ini` would be lost at the next launch.
- Both `/roms` and `/roms2` are checked, each only when mounted. Only existing files are changed; a key missing from its section is never added.
- Card values are `true`/`false`, because the card check accepts only lower-case letters. The boot script writes them as PPSSPP's `True`/`False`. The card check was not loosened.
- Nothing is written while PPSSPP runs (`PPSSPPSDL` or `PPSSPP`). Undo waits in the journal until PPSSPP has stopped.
- Keys and sections were checked in PPSSPP's source (`Core/Config.cpp`): `FrameSkip` (0 to 4), `InternalResolution` (1 = 1x, 2 = 2x), `AutoFrameSkip`, `SkipBufferEffects`, all in `[Graphics]`. Turning on AutoFrameSkip makes PPSSPP turn off SkipBufferEffects, so the help text says so.
- Source of the paths: dArkOS (checked in its source tree) keeps them at `/roms/psp/ppsspp/PSP/SYSTEM/` (and `/roms2`). dArkOSRE has the same layout in its archive (`opt/ppsspp/backupforromsfolder/ppsspp/PSP/SYSTEM/`). ArkOS could not be checked: its repository did not download here, so no ArkOS path is claimed.

**Not done or not tested.**
- The "Balanced" and "Speed first" presets, the preview of exact lines, and a separate Restore button are not built. The brief asked for the four settings; Remove already restores the originals.
- Not tried on a real handheld or card. Tests use a made-up ini. Frame rates were not measured and are not promised.
- Not checked: whether the PPSSPP builds on dArkOSRE or ArkOS also copy `.sdl` over `.ini` at launch.

**If this breaks, look at.**
- `edit_ini_key` and `ini_key_line` in `handheld/payload/boot.sh`: the section test, CRLF handling, and the missing final newline.
- `setting_files` (`ppsspp` case): the paths, and the mount check.
- The `ini:*` checks in `allowed_entry`: a journal entry is refused when its style or file does not match.
- `test/handheld-ppsspp.test.ts`: run it alone to see which case fails.
