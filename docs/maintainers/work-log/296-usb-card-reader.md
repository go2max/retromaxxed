# 296: Use the handheld as its own card reader (part 1 and first module)

**What it does.** Nothing for the owner yet. It adds two things:

1. `docs/usb-card-reader.md`: what each system's start-up program can do over USB. Every item is marked found, not found or guessed, with links to the lines read.
2. `src/core/usb-boot.ts`: adds or removes one marked block in a U-Boot `boot.ini` text. The block shares the start-up card over USB only when a request file exists. Nothing calls it.

**Files.** `src/core/usb-boot.ts`, `test/usb-boot.test.ts`, `test/fixtures/usb-boot/` (two short sample boot.ini texts written for the tests, and a README linking the originals), `docs/usb-card-reader.md`.

**Decisions and why.**
- Pure text in, text out. No card, handheld or button is touched, because a wrong `boot.ini` stops a handheld starting.
- Refuse anything not recognised: the first line must be `odroidgoa-uboot-config` and the file must load the kernel from `mmc 1:1`.
- Removal only takes out a block that matches what was added, byte for byte. An edited block is left alone.
- The request is a one-byte file (`1`). The block sets it to `0` and writes it back before `ums`, so a request is used up before sharing starts.
- `ums 0 mmc 1` only shares the boot card. The second slot's number was not found, so the block does not yet share both cards.

**Not done or not tested.**
- U-Boot script not run (no U-Boot sandbox or hush here). Whether `ums` returns when no cable is detected on the board: not found, and it may hang.
- No fixtures for dArkOS, dArkOSen or arkos4clone: the texts could not be fetched.
- Images not downloaded. Originals not copied.
- Not connected to any button, card or `handheld/app.sh`.

**If this breaks, look at.** `src/core/usb-boot.ts`: the header check and the block text (`BLOCK_BODY`). The owner's test steps are in `docs/usb-card-reader.md`.
