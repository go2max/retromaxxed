# 2. Change emulator settings through the handheld app

**Decided:** for the issue series that changes emulator settings. Issue: [#126](https://github.com/go2max/rk3326-studio/issues/126)

## The problem

Emulator settings (RetroArch, PPSSPP, EmulationStation) live on the handheld's Linux partition. Windows and macOS can't write that partition, so the desktop app can't change them directly.

## The choice

The desktop app writes the person's choice to `rk3326-studio/settings.conf` on the card, as `set.<id>=<value>` lines. The handheld app reads those lines at every start: two start-up services, installed by `handheld/app.sh`, run `handheld/payload/boot.sh` as root. It changes only the keys the catalogue lists (`data/handheld-settings.json`). Before a value is changed, the original line is written to the undo list. Removing the handheld app puts every original back, if the setting still holds the value the app set.

The same `settings.conf` also carries choices that are not emulator settings: the start-up volume, the clock, the time zone, the console menu (`hidden=`, `sort=`), backgrounds and screensaver, game logs, and custom collections. They use the same start-up route and the same undo list. The table below shows which issue uses which.

Things that make it safe:

- The card can only name an id from the catalogue and one of its values. It never names a file, key or path.
- "Leave as it is" means no line, so the handheld keeps its own setting.
- A setting the person changes on the handheld after the app set it is left alone.
- A key that is missing from a file is never added. The app writes a plain note in `handheld-changes.txt` instead.
- While RetroArch is running, the emulator settings wait for the next start and a note says so. Each other emulator (PPSSPP, Mupen64Plus, Flycast) is skipped only while its own program runs, and its file is changed at the next start.

## Other ways, and why not

| Route | Why not (for now) |
|---|---|
| Wi-Fi remote services (the system's own "Enable Remote Services") | Needs Wi-Fi on the handheld, and the owner to know the handheld's address. Opens more than settings. Kept as a fallback for #127. |
| Helper script on the games partition, started from the handheld's Tools menu | This is the route the change uses. The owner runs the helper once from the Tools menu, which installs the two start-up services. After that it runs at every start without the menu. |
| Direct access to the Linux partition from the desktop | Riskiest: the partition format differs (btrfs or ext4), and third-party drivers have corrupted it on ArkOS. Not built. |

## What isn't proven until it's tried on a handheld

- That RetroArch 32-bit and 64-bit both read the RetroArch keys in the catalogue from their config files. The tests use made-up files shaped like them.
- That RetroArch picks up the change at the next start, and that `pgrep` finds RetroArch on dArkOS while it runs.
- That each setting has the effect its help text says.
- Each route above, on a real card, including the failures.
- The partition format on each system. The btrfs claim comes from the issue text and is not checked in this repository.

## How the code is arranged

- `data/handheld-settings.json`: the catalogue. Ids, names, help, files, keys and values.
- `src/core/handheld-catalogue.ts`: reads and checks the catalogue.
- `src/core/handheld.ts`: the desktop side. Writes and keeps `set.` lines.
- `handheld/payload/boot.sh`: the handheld side. The table is built from the catalogue when the app is built. `apply_emulator_settings` does the changes; `undo_entry` and `restore_matching` put them back.
- `handheld/app.sh`: installs the helper and the two start-up services (`rk3326-studio-before.service`, `rk3326-studio-volume.service`).

## Affected issues

Checked on 28 December 2026 with read-only `gh api` calls and by reading the code at this commit. "Not built" means no code path exists for it yet. Route names: **set line** = `set.<id>=` in `settings.conf`, applied by `boot.sh` at start; **other line** = another key in `settings.conf`, applied at start; **card files** = files the app writes on the card and the start script reads; **desktop only** = no handheld change.

| Issue | What it changes | Route used | Where in the code |
|---|---|---|---|
| #17 RetroArch Config Backup (closed) | Asked for a copy of RetroArch settings. No backup feature found. | Not built. The start script keeps originals only for undo. | `handheld/payload/boot.sh` `keep_original` |
| #18 Cloud Backup Sync Hook (open) | Where backups are stored, on the computer. | Desktop only. | Not built |
| #23 In-App Firmware Downloader (open) | Downloads firmware files. Not a settings change. | Not built. Would be card files. | Not built |
| #31 Offline Wi-Fi Credential Injector (open) | Writes Wi-Fi name and password to the handheld. | Not built. Needs decision route 1 or 3. Only a read-only Wi-Fi check exists. | `handheld/payload/boot.sh` `probe_wifi`, `src/core/wifi-check.ts` |
| #32 Offline SSH & Samba Enabler (open) | Turns on remote login and file sharing. | Not built. Needs a route; not in the catalogue. | Not built |
| #33 Offline Timezone & Locale Setter (closed) | Time zone: yes. Keyboard layout: not built. | Other line (`timezone=`), applied at start. | `boot.sh` `apply_timezone`; `src/core/handheld.ts` `formatSettings`, `KNOWN_KEYS` |
| #37 RetroAchievements Configurator (open) | Login in RetroArch's config: enable, user name and password. | Request file on the card (`retroachievements-request.txt`), applied at start, removed after use. | `src/core/retroachievements.ts`, `boot.sh` `retro_stage` |
| #40 Pre-Boot Audio & Brightness Defaults (open) | Start-up volume: yes. Start-up brightness: yes, as a percent of the backlight's maximum (20 to 100), written at start. | Other lines (`volume=`, `brightness=`), applied by the after-EmulationStation stage. | `boot.sh` `set_volume`, `set_brightness`, `after_stage`; `handheld.ts` `formatSettings` |
| #59 Custom Collection Builder (closed) | Writes collection lists and adds them to the menu. | Card files (`rk3326-studio/collections/*.list`), read at start. | `boot.sh` `apply_collections`, `edit_custom_list`; `src/core/collections.ts`, `handheld.ts` `saveCollectionList` |
| #61 One-Click Optimal Core Presets (open) | One core per system. | Not built. The catalogue has no core setting. | Not built |
| #62 PSP Standalone PPSSPP Optimizer (closed) | PPSSPP `Graphics` keys in `ppsspp.ini`. | Set line (catalogue `psp`). | `catalogue` `psp`; `boot.sh` `edit_ini_key`, `setting_files` |
| #63 N64 & Dreamcast Performance Tuner (closed) | Keys in `mupen64plus.cfg` and `emu.cfg`. | Set line (catalogue `n64`, `dreamcast`). | `catalogue` `n64`, `dreamcast`; `boot.sh` `edit_ini_key` |
| #64 Per-System Aspect Ratio & Scaling (closed) | Screen shape per console, in RetroArch's per-core files. | Set line (catalogue `shape`), written at start. | `boot.sh` `apply_core_overrides`, `shape_pairs` |
| #65 Rumble & Analog Stick Calibration (open) | Stick deadzones, rumble. | Not built. | Not built |
| #66 Auto-Save & Auto-Load State Toggle (closed) | Save on quit, start at the saved moment. | Set line (catalogue `auto_save`, `auto_load`). | `boot.sh` `set_key`; `handheld.ts` `formatSettings` |
| #67 Rewind & Fast-Forward Speed Setup (closed) | Rewind, fast-forward speed, rewind length for older consoles. | Set line (catalogue `rewind`, `fast_forward`, `rewind_cores`, `rewind_buffer`); per-core files for the last two. | `boot.sh` `set_key`, `apply_core_overrides` |
| #68 Shader & Filter Preset Picker (open) | On or off only. The preset picker is not built. | Set line (catalogue `shaders`). | `catalogue` `shaders`; `boot.sh` `set_key` |
| #69 RetroArch Menu Lock / Kid Mode (open) | EmulationStation kid or kiosk mode. | Not built. The `es` style exists but no entry uses it. | `boot.sh` `set_key` (`es` style) |
| #70 Config Diff & Reset to Stock (open) | Shows changes and resets them. | Not built. Reset would use the undo list. | `boot.sh` `undo_entry` |
| #79 Emulator Log Viewer (closed) | Turns on RetroArch log files. The viewer is desktop only. | Written at start by `apply_record`, not from the catalogue. | `boot.sh` `apply_record` |
| #80 Low-Battery Shutdown Threshold (open) | Battery warning level. | Not built. | Not built |
| #83 Dark & Light Theme Support (closed) | Asked for a colour scheme that follows the computer. No code found. | Not built. | Not built |
| #112 Video and Theme Manager (open) | Themes and background pictures on the card. | Card files, plus other line (`backgrounds`). | `boot.sh` `apply_backgrounds`, `theme_dir`; `handheld.ts` `addBackground`, `removeBackground` |
| #127 Wi-Fi Management Hub (open) | Not built. Would use the Wi-Fi fallback in the table above. | Not built. | Not built |
| #149 Console Menu Organizer (closed) | Hidden consoles and sort order. | Other line (`hidden=`, `sort=`), applied in the start stage. | `boot.sh` `apply_console_menu`; `handheld.ts` `saveConsoleMenu`, `SORT_CHOICES` |
| #180 Favorites tool (closed) | Desktop: removes favourites from the card's game lists. Handheld: clears "last played" at start. | Card files, edited on the desktop through `src/core/changes.ts` so History can undo it. Other line for last played (`clear_pending`). | `src/core/favorites.ts`, `src/main/tools/favorites.ts`; `boot.sh` `run_clear`, `clear_last_played` |

Issue #305 is the one checklist for the real-card tests. It is not changed by this decision.
