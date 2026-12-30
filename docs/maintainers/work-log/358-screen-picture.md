# 358: a picture of the handheld's screen

## Finding (from public sources, no handheld)

**Can't be done over the SSH link alone with what is on the handheld.** Reading the picture needs a small reader that
talks to the display driver, run as root. None is on the handheld, and putting one there needs the owner's yes.

- **/dev/fb0 won't show the game.** RetroArch's KMS path puts its frames on an overlay plane. It sets its own console
  buffer on the CRTC underneath ([drm_gfx.c](https://raw.githubusercontent.com/libretro/RetroArch/master/gfx/drivers/drm_gfx.c),
  `drm_plane_takes`, `console`). An fbdev view most likely shows that console. Whether dArkOS's kernel has fbdev
  emulation was not checked: its kernel source was not reachable.
- **The working route is a DRM plane read-back.** List the planes, take each plane's framebuffer (GETFB2: size,
  pixel format, modifier, pitch, handle), map it. RetroArch adds its frame buffers with `drmModeAddFB` and no
  modifier, so they are linear ([drm_ctx.c](https://raw.githubusercontent.com/libretro/RetroArch/master/gfx/drivers_context/drm_ctx.c)).
  The menu's buffer (EmulationStation on SDL2 with libmali GBM,
  [README](https://raw.githubusercontent.com/christianhaitian/EmulationStation-fcamod/master/README.md)) was not checked.
  A non-zero modifier must be refused.
- **Rights.** The kernel gives the handle only to the DRM master or to CAP_SYS_ADMIN
  ([drm_framebuffer.c](https://raw.githubusercontent.com/torvalds/linux/master/drivers/gpu/drm/drm_framebuffer.c), lines 558 and 636).
  So a read needs root. The dArkOS build gives user `ark` passwordless sudo and the `video` and `render` groups
  ([utils.sh](https://raw.githubusercontent.com/christianhaitian/dArkOS/master/utils.sh), lines 75-83). That is the
  build's setting, not checked on a device, and other images may differ.
- **Rotation.** RetroArch turns the frame with the plane's `rotation` property, and the buffer stays in the panel's
  native orientation. The picture needs the plane's turn and the panel's mounting. Only a device can give the mounting.
- **Pixel formats.** RetroArch uses XRGB8888 for cores that want 32-bit and RGB565 for the rest. Rows are read with
  the kernel's pitch, not width times bytes.
- **Not reached:** libgo2's source (the repo name in the build script gave only a Makefile), the dArkOS kernel
  config, and the GitHub tree API. Speed and battery cost were not measured.

## What was built

- `src/core/handheld-screen-picture.ts`: `checkFrameSpec` and `framePicture`. Give a frame, its size, format
  (RGB565 or XRGB8888), row length and turn; get a PNG as the screen shows it. Anything that does not fit is refused
  with one sentence before a byte is read. A short frame is refused, never drawn.
- `test/handheld-screen-picture.test.ts`: 21 tests with made-up frames (colours, byte order, padding, the four turns,
  refusals). Breaking the 90-degree mapping fails two of them.

## Not built, on purpose

- No read over SSH and no reader on the handheld. Nothing is installed or changed there.
- No "Take a picture" button on the Wi-Fi page: it would promise a picture nothing can yet deliver.
- The converter has no caller yet. It is kept because the reader is the next step and needs it.

## For a real handheld (checklist for #358)

1. `ls /dev/fb0` and `cat /sys/class/graphics/fb0/virtual_size`: does fbdev exist, and what does it show?
2. `sudo -n true` as `ark`: passwordless sudo?
3. A throwaway reader (not on the card) prints each plane: id, type, rotation, fb size, format, modifier, pitch.
4. Measure the mounting: which turn makes the picture upright, for the menu and for RetroArch.
5. Check a menu picture and a game picture against the screen by eye.

If this breaks, look at `framePicture` and `sourceOf` in the core file: the turn direction is clockwise.
