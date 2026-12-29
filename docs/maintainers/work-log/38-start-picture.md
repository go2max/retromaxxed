# 38: Start-up picture (logo.bmp)

## What it does
Tools tab, "Start-up picture". Shows the card's `logo.bmp` on the BOOT partition and its size, depth and row order.
The person chooses a JPG or PNG from their computer, picks fit or fill, and a turn. The preview shows the file as it
is stored and as it will be seen. "Write the picture" replaces `logo.bmp` with the same size, depth and row order. One
Undo in History puts the old file back exactly.

## Files
- `src/core/start-logo.ts`: BMP header read (24 and 32 bit, uncompressed), encode and decode, turns, placement, card
  reading, the plan and the apply.
- `src/main/tools/start-picture.ts`: the window's actions (status, choose, preview, apply). Decodes and resizes with
  Electron's nativeImage, the same resize as personal photos.
- `src/renderer/src/tools/start-picture/tool.tsx` and `tool.css`: the screen.
- `src/core/changes.ts`: `bootWriteRefusal` (logo.bmp is writable by the start-up writer only), `ROOM_MARGIN_BYTES` exported.
- `src/core/personal-photos.ts`: `placement` and `onBlackScreen` take an optional canvas size (default unchanged).
- `test/start-logo.test.ts`: 39 tests.

## Decisions and why
- Same shape as the card's file: 40-byte header, no compression, 24 or 32 bit, pixel data right after the 54-byte
  header. Anything else is refused with a plain reason. Row order and padding are kept.
- Turn: the app does not know how a handheld shows the file. "Turn the file as the handheld shows it" pre-turns the
  stored file the other way, so the preview "as it will be seen" is upright when the person's choice is right.
- No logo.bmp: nothing is written unless the person presses "Guess 640 by 480, 24 bit". The note says it is a guess.
- A BMPs folder is reported, never used. It may show pictures instead of logo.bmp.
- Writes go through `applyBootFiles` (copy first, temporary name, read back). The name is the card's own (any case).
- logo.bmp is added to the start-up writer only. Restores from a backup still refuse it (`bootRefusal` unchanged).

## Not done or not tested
- Not seen on a handheld: whether the picture is upright and undistorted. Tracked on #305, not edited.
- Units that show the file at half width: no check. The preview shows the size, nothing more.
- Crop is not built: "fill" crops the edges, as personal photos does.
- Windows dialogs and Windows drives: not tested.
- Real app (xvfb, sample card copy with a logo.bmp): fit, turn 90, write, and an unreadable picture. Screenshots were
  taken at 1080 light and 640 dark. No screenshot of the guess path beyond the empty state.

## If this breaks, look at
- A file of the wrong shape: `encodeLogo` and `readLogoHeader` in `src/core/start-logo.ts` (test "round trip").
- Sideways picture: `renderLogo` and `turnPixels` (the turn direction is tested).
- Write refused for logo.bmp: `bootWriteRefusal` in `src/core/changes.ts`.
- Nothing happens on "Choose a picture…": `choose` in `src/main/tools/start-picture.ts`.
