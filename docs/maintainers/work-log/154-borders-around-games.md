# 154: Borders around games (RetroArch overlays)

## What it does
The Handheld tab's Borders section: for one console, choose a PNG of 640 by 480 pixels with a clear middle. The app
checks it, shows a preview over a grey game picture, and on Set writes the PNG and our own .cfg to the card. The
handheld copies them to RetroArch's overlay folder at its next start and sets two keys in that console's override file.
Off takes it away and puts the override file back.

## Files
- `src/core/border.ts`: checks on decoded pixels (size, file size, clear middle), game picture box, .cfg text.
- `src/core/border-card.ts`: borders.txt and the card copies; writes through the card gate.
- `src/main/handheld.ts`: pick and save; decodes with nativeImage (toBitmap, BGRA) and checks again on save.
- `src/renderer/src/handheld/Borders.tsx`, `handheld.css`: section and preview.
- `handheld/payload/boot.sh`: `apply_borders`, journal kind `bordnew`, overlay path check for `input_overlay`.
- Tests: `test/border.test.ts`, `test/handheld-borders-boot.test.ts`, `test/border-png.ts` (test-only PNG writer).

## Decisions and why
- Keys (RetroArch sources): retroarch.cfg template has input_overlay_enable, input_overlay, input_overlay_opacity;
  task_overlay.c reads overlays, overlayN_overlay, overlayN_full_screen.
- The game picture box is the console's native size fitted to 640 by 480, centred ("Original shape"). Native sizes are
  NES 256x240, SNES 256x224, Game Boy 160x144, Mega Drive 320x224 (in border.ts).
- Only the four consoles that already have override files. Other consoles are refused.
- A file the person already has with the same name is never replaced. Borders for games are not built.

## Not done or not tested
- Not on a real handheld: whether the game picture lines up with the clear middle depends on the screen-shape setting.
- Aspect keys are not written. The override file's aspect keys are the screen-shape setting's (#64), so a border only
  lines up when that setting is "Original shape".
- The preview is a plain grey box, not a picture of the handheld's screen.

## Done when
| Line | Status | Test |
| --- | --- | --- |
| Overlay for one console appears there only | met (fake root) | "a border for one console is copied to both overlay folders..." |
| Off removes it on the next start | met (fake root) | "off (the console leaves the list)..." |
| Wrong-sized image warns before install | met: refused with sizes | "a wide 320 by 240..." (border.test.ts) and boot test |
| Missing image refused | met for a damaged or missing file | "a file that is not a PNG is refused" |
| Preview matches a real screen | needs a real device | not met |

## If this breaks, look at
- Refusals: `checkBorder` (border.ts) and `border_png_ok` / `apply_borders` (boot.sh). They must agree on 640 by 480.
- Override keys: `apply_borders` in boot.sh, `override_add` for the write, and `overlay_cfg_path_ok` for the path.
