# 64: Screen shape per console

**What it does.** For NES, SNES, Game Boy and Mega Drive, the card can ask for one of three screen shapes: Original shape,
Fill the screen, or Sharp pixels (integer scale). "Leave as it is" writes nothing. The choice is made on the Handheld tab
and written by the boot script into RetroArch's per-core override file, in both RetroArch folders (32-bit and 64-bit).
Global `retroarch.cfg` is not changed.

**Files.**
- `handheld/payload/boot.sh`: section "Per-console settings" (keys, shape pairs, `override_add`, `apply_core_override(s)`),
  journal kind `ovkey` and its undo, and the `ovnew` undo (now also used for new files).
- `data/handheld-settings.json`: a `shape` list, four entries (`shape_nes`, `shape_snes`, `shape_gb`, `shape_md`).
- `src/core/handheld-catalogue.ts`: file name `shape_core`, `SHAPE_SETTINGS`.
- `src/renderer/src/handheld/ShapeDrawing.tsx` (new), `HandheldTab.tsx` (Screen shape section), `handheld.css`.
- `test/handheld-rewind-boot.test.ts`: fake-root tests for both settings, both folders, every order of set and remove.

**Decisions and why.**
- Keys, from RetroArch master (libretro/RetroArch, read 2026-12-28; https://github.com/libretro/RetroArch):
  `video_force_aspect` (configuration.c, default true; `stretch = !video_force_aspect` in gfx/video_driver.c) and
  `video_scale_integer` (settings/settings_def_video_output_misc.h). Original = both as default; Fill = force_aspect false;
  Sharp = force_aspect true + scale_integer true. No aspect_ratio_index number is used, because its values change by version
  (default is ASPECT_RATIO_CORE, config.def.h). So "Original shape" uses the aspect ratio set in retroarch.cfg.
- Ownership is per line. A key the app adds is journaled (`ovkey`) with its value and whether a line break was added.
  Undo removes only that exact line. A key the person already set is kept and reported, never replaced.
- Rewind and shape share one journal group per folder and core (`ov:<folder>:<core>`). Each boot takes back that group
  (newest first), then writes what the card asks for. So both features can be set, removed or undone in any order.
- Journal entries from the rewind-only version (`rewind:*`, kinds `ovold`/`ovnew`) are taken back once, then rewritten.
- Behaviour change for rewind: a `rewind_enable` or `rewind_buffer_size` the person set is now kept and reported, not replaced.

**Not done or not tested.**
- Nothing was tried on a real handheld. Tests use a fake root only (`handheld-rewind-boot.test.ts`, 21 tests).
- No "approve replacing" step for the person's own override. The app shows no existing override and never replaces one.
- Only the four cores rewind already uses. mGBA, PCSX and others are not offered.
- The drawings are on 640 by 480, the size pictures are fitted to. The handheld's own screen size is not known to the app.
- Screenshots: `work/64/light1080.png` and `work/64/dark640.png` (the screen-shape section, sample card).

**If this breaks, look at.** `override_add` and `apply_core_override` in `boot.sh`, the `ovkey` case in `undo_entry`,
and `shape_pairs`. A wrong file shows up in `roms/rk3326-studio/handheld-changes.txt` and the journal in
`var/lib/rk3326-studio/changes.tsv` on the card.
