# 15 Standalone emulator saves

## What was checked (public sources, links)
- PSP, ArkOS-family (dArkOS): `ppsspp/ppsspp.sh` in christianhaitian/dArkOS. It makes `psp/PSP/SAVEDATA` and `psp/SAVEDATA`
  under the games folder for the Retroarch core, and sets the standalone config folder to `/<games>/psp/ppsspp`.
  Both SAVEDATA folders are now tested. The ArkOS-style `psp/ppsspp/PSP/SAVEDATA` is tested too.
- DraStic: `drastic/configs/drastic.cfg.rk2023` sets `backup_in_savestates = 1`. The file does not say where the
  save folder is, so no DraStic place was added.
- Flycast (Dreamcast): dArkOS `retroarch/configs/retroarch-core-options.cfg.503` sets `reicast_per_content_vmus = "VMU A1"`.
  That shows per-game VMU files exist, but not their folder or name. No VMU kind was added.
- Not checked: Mupen64Plus (Rice, Glide64mk2, GlideN64), Flycast standalone, DuckStation, PCSX-ReARMed, ScummVM,
  OpenBOR, PICO-8. GitHub search rate limit hit at 22:07 UTC, and these were not opened. Listed as unknown.

## Decisions
- No new kind was added without a source. A game .bin, .cue, .cso or .iso never counts as a save. A test breaks
  this once (adding .bin to the list made it fail).
- Linux-partition list in the backup sentence: not written. No source found in this run, so no emulator was named.
- Full disk naming files: not done. The backup stops and removes its zip, as before.

## If this breaks, look at
- `data/save-types.json` (the one list), and the PSP tests at the end of `test/save-kinds.test.ts`.
