# Credits

This file names the work RK3326 Studio builds on: the libraries the app ships with, the programs it bundles, and the data it reads. Each licence must be checked before anything is reused. Where we couldn't find something, it says "not found". Nothing here is a guess.

For the policy on what may be posted, see [docs/content-policy.md](docs/content-policy.md).

## Libraries shipped in the app

These are the `dependencies` in `package.json`. Their licence is taken from each package's own `package.json` in `node_modules`. Libraries they pull in are listed in `package-lock.json`.

| Name | Version | Licence | Address |
| --- | --- | --- | --- |
| `7zip-bin` | 5.2.0 | MIT (wrapper) | https://github.com/develar/7zip-bin |
| `electron-updater` | 6.8.11 | MIT | https://github.com/electron-userland/electron-builder |
| `fast-xml-parser` | 5.12.2 | MIT | https://github.com/NaturalIntelligence/fast-xml-parser |
| `react` | 19.3.1 | MIT | https://react.dev |
| `react-dom` | 19.3.1 | MIT | https://react.dev |
| `yauzl` | 3.4.0 | MIT | https://github.com/thejoshwolfe/yauzl |
| `yazl` | 3.3.1 | MIT | https://github.com/thejoshwolfe/yazl |

## Programs bundled in the app

| Name | Version | Licence | Address |
| --- | --- | --- | --- |
| 7-Zip, the `7za` program inside `7zip-bin` | 16.02 (as printed by `7za i`) | 7-Zip's own licence text: not found in the package. The wrapper `7zip-bin` is MIT. | https://www.7-zip.org |
| Electron, the app's runtime (listed as a development dependency in `package.json`) | 45.8.2 | MIT (in its `package.json`). Licences of the parts it contains (Chromium, Node.js): not found. | https://www.electronjs.org |

## Data the app reads

Names, checksums and settings taken from these projects. The app stores the facts, not their files.

| Source | Used for | Licence | Address |
| --- | --- | --- | --- |
| libretro-database | cheat codes (`data/cheats`) | CC BY-SA 4.0, as stated in `scripts/build-cheat-index.mjs` | https://github.com/libretro/libretro-database |
| libretro-thumbnails | names of in-game pictures (`data/art`) | not found | https://github.com/libretro-thumbnails |
| libretro docs | BIOS checksums and file names (`data/bios-details.json`) | not found | https://github.com/libretro/docs |
| dArkOS (christianhaitian) | emulator choices (`data/emulators.json`, from `es_systems.cfg.rk3326`) and system names | not found | https://github.com/christianhaitian/dArkOS |
| arkos4clone (lcdyk0517) | device files used to match screens and boards (`data/screens.json`, `data/system-markers.json`) | not found | https://github.com/lcdyk0517/arkos4clone |
| dArkOSen-R36S (djparentx) | system guidance and Wi-Fi driver tables (`data/systems.json`, `data/wifi-adapters.json`) | not found | https://github.com/djparentx/dArkOSen-R36S |
| dArkOSRE-R36 (southoz) and dArkOS-G80CA-RE | system guidance and boot file names (`data/system-markers.json`) | not found | https://github.com/southoz/dArkOSRE-R36 |
| AmberELEC, EmuELEC, ROCKNIX distribution | boot file markers (`data/system-markers.json`) | not found | https://github.com/AmberELEC/AmberELEC · https://github.com/EmuELEC/EmuELEC · https://github.com/ROCKNIX/distribution |
| Handhelds Wiki, R36S clones page | board signs (`data/board-signs.json`) | not found | https://handhelds.wiki/R36S_Clones |
| PPSSPP (hrydgard) | speed presets and defaults (`data/handheld-presets.json`) | not found | https://github.com/hrydgard/ppsspp |
| Flycast (flyinghead) | speed presets and defaults (`data/handheld-presets.json`) | not found | https://github.com/flyinghead/flycast |
| RetroArch (libretro) | setting names (`data/handheld-settings.json`) | not found | https://github.com/libretro/RetroArch |
| gpsp (libretro) issue 228 | save file pairs (`data/save-pairs.json`) | not found | https://github.com/libretro/gpsp |
| Mupen64Plus video plugins | speed presets (`data/handheld-presets.json`) | not found | https://github.com/mupen64plus |
| Battery University BU-903, US EPA and LAFD pages | battery wording (`data/battery.json`) | not found | https://www.batteryuniversity.com/article/bu-903-how-to-measure-state-of-charge · https://www.epa.gov/recycle/frequent-questions-lithium-ion-batteries · https://lafd.org/lithiumion-battery-safety |
| GBATEK (problemkaputt.de) | GBA cartridge backup IDs (`data/save-pairs.json`) | not found | http://problemkaputt.de/gbatek-gba-cart-backup-ids.htm |
| aircrack-ng rtl8812au | Wi-Fi adapter notes (`data/wifi-adapters.json`) | not found | https://github.com/aircrack-ng/rtl8812au |
| AeolusUX R36S-DTB | device tree notes (`data/screens.json`) | not found | https://github.com/AeolusUX/R36S-DTB |
| Linux kernel | driver references (`data/wifi-adapters.json`) | not found | https://github.com/torvalds/linux |
| ArkOS (christianhaitian) | the community this builds on | not found | https://github.com/christianhaitian/arkos |
| EmulationStation | the game list format this builds on | not found in the repository | not found |

The scripts `scripts/build-cheat-index.mjs`, `scripts/build-art-index.mjs` and `scripts/build-emulators.mjs` build the cheat, picture and emulator data from the sources above.
