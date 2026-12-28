# Use the handheld as a card reader (USB cable): facts and first module

This is the work for issue #296. It has two parts.

- **Part 1: facts.** What the start-up programs of each system can do. Every item is marked **found**, **not found** or **guessed**. Each found item links to the line it was read from.
- **Part 2: a module.** Code that can add and remove one marked block in a `boot.ini` text. It is **not connected** to any button, card or handheld. The owner tests it by hand first (steps at the end).

Nothing here was tried on a handheld. No card or handheld was written.

## Part 1: facts

Which systems: dArkOSRE, dArkOSen, dArkOS and arkos4clone (the four in the issue, as the owner named them), plus ROCKNIX for comparison. The original ArkOS is not covered here: its owner archived the repository on 2025-12-30.

Notes on how these were read:

- GitHub pages (`github.com/...`) could not be opened from this session. Raw files (`raw.githubusercontent.com/...`) could. Line numbers below are the line numbers of the file as it was fetched on 28 December 2026.
- Image files (`.img`) were **not** downloaded.

### (a) Which U-Boot is in each image, and its USB options

| System | U-Boot in the image | `CMD_USB_MASS_STORAGE` (`ums`) | `CMD_ROCKUSB` | USB gadget | hush |
|---|---|---|---|---|---|
| dArkOSRE | **not found** (no image read) | **not found** | **not found** | **not found** | **not found** |
| dArkOSen | **not found** | **not found** | **not found** | **not found** | **not found** |
| dArkOS | **not found** | **not found** | **not found** | **not found** | **not found** |
| arkos4clone | **guessed**: a Hardkernel ODROID-GO fork. A sister project says the arkos4clone U-Boot is that fork ([reppard README, line 82](https://github.com/reppard/r36s-v20-arkos4clone/blob/main/README.md#L82)); the arkos4clone repo itself was not read | **not found** | **not found** | **not found** | **not found** |
| ROCKNIX (RK3326) | **not found** | **not found** | **not found** | **not found** | **not found** |

What **was** found is the config of the Hardkernel U-Boot that this family is built from (the file the issue names). This does not prove what any image ships:

- [`configs/odroidgoa_defconfig`, line 414](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L414): `CONFIG_HUSH_PARSER=y` — **found**
- [line 534](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L534): `CONFIG_CMD_ROCKUSB=y` — **found**
- [line 548](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L548): `CONFIG_CMD_USB_MASS_STORAGE=y` — **found**
- [line 1202](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L1202): `CONFIG_USB_GADGET_DWC2_OTG=y` — **found**
- That file has **no** `CONFIG_CMD_UMS_ABORT_KEYED` (so no key stops `ums`).

Two more findings that change the plan:

- **Some clones do not read `boot.ini` at all.** arkos4clone's sister project says: "Rockchip U-Boot ignores `boot.ini`. It boots through `extlinux`, like the stock card" ([reppard/r36s-v20-arkos4clone README, line 83](https://github.com/reppard/r36s-v20-arkos4clone/blob/main/README.md#L83)). That project uses Rockchip's own U-Boot, pinned at commit `1c535d6`, and its config has `CONFIG_CMD_USB_MASS_STORAGE=y` ([rk3326_defconfig, line 56](https://raw.githubusercontent.com/rockchip-linux/u-boot/1c535d65b8509f388d09e49fb6961f49fda35a1d/configs/rk3326_defconfig)). **Found** for that fork only, not for the four systems. On such a board the `boot.ini` block does nothing.
- The Hardkernel-style `boot.ini` files start with the line `odroidgoa-uboot-config` (see (b)). That is evidence that the boot.ini is read by the Hardkernel-family U-Boot. **Guessed** that the four systems' U-Boot is that family.

### (b) `boot.ini` as shipped

| System | Found? | Text | Which card it loads from | Load command |
|---|---|---|---|---|
| dArkOSRE | **found** | [southoz/dArkOSRE-R36 `files/BOOT/boot.ini`](https://github.com/southoz/dArkOSRE-R36/blob/main/files/BOOT/boot.ini) (copied to `test/fixtures/usb-boot/darkosre-boot.ini`) | `mmc 1:1` on every load line ([line 10](https://github.com/southoz/dArkOSRE-R36/blob/main/files/BOOT/boot.ini#L10), [11](https://github.com/southoz/dArkOSRE-R36/blob/main/files/BOOT/boot.ini#L11), [13](https://github.com/southoz/dArkOSRE-R36/blob/main/files/BOOT/boot.ini#L13)). **Guessed** that mmc 1 is the SD card: the file does not say. | `load mmc 1:1 ${loadaddr} Image`, then `uInitrd`, then the `.dtb`, then `booti` |
| dArkOSen | **not found** | The README says the DTB selector is in `/boot` and was borrowed from dArkOSRE ([djparentx/dArkOSen-R36S README, line 17](https://github.com/djparentx/dArkOSen-R36S/blob/main/README.md#L17)). The file was not found at the paths tried. | – | – |
| dArkOS | **not found** | Not found at the paths tried. | – | – |
| arkos4clone | **not found** | The install guide says to copy `boot.ini` and two `.dtb` files from `consoles/<device>/` ([arkos4clone wiki, "Manual Configuration"](https://github.com/lcdyk0517/arkos4clone/wiki/Installation)). The file itself was not fetched: the path in a search result returned 404. | – | – |
| ROCKNIX | not applicable | Not checked. | – | – |

Extra fixture (not one of the four systems), a community clone card: [faul696/my-r36s-clone-arkos-files `boot.ini`](https://github.com/faul696/my-r36s-clone-arkos-files/blob/main/boot.ini), same header and `mmc 1:1` loads ([line 1](https://github.com/faul696/my-r36s-clone-arkos-files/blob/main/boot.ini#L1), [line 19](https://github.com/faul696/my-r36s-clone-arkos-files/blob/main/boot.ini#L19)).

**The panel picker.** dArkOSRE and dArkOSen have a "DTB selector" that lives in `/boot` ([dArkOSen README, line 60](https://github.com/djparentx/dArkOSen-R36S/blob/main/README.md#L60)). How it picks a file (copies a `.dtb`, or edits `boot.ini`) is **not found**. Whether it uses buttons is **not found**.

### (c) How ROCKNIX's recovery mode works

- The ROCKNIX page says: "On most devices, hold Volume Down while device boots." and "Your PC should now see all your handheld storage devices as USB mass storage." ([rocknix.org/play/add-games, text lines 6325 and 6328–6336](https://rocknix.org/play/add-games/)). The page says "RK3566 only" next to the note about connecting the cable before starting (line 6320). It does **not** name RK3326 for recovery, so the claim that it works on RK3326 is **guessed**.
- On the RP5 (SD865) the choice is a GRUB menu entry (same page, line 6328). That is not the RK3326 path.
- How the RK3326 build does it (U-Boot command, script or kernel) is **not found**: the ROCKNIX build files were not reachable.

### (d) What `ums` does without a cable, with a pulled cable, and with two devices

Source read: [`cmd/usb_mass_storage.c`](https://raw.githubusercontent.com/u-boot/u-boot/master/cmd/usb_mass_storage.c) on U-Boot `master` (fetched 28 December 2026). This is **not** the RK3326 U-Boot version; the version in the image is **not found**.

- Syntax: `ums <USB_controller> [<devtype>] <dev[:part]>`; the example in the source is `ums 0 mmc 0`. Help text: [lines 266–270](https://raw.githubusercontent.com/u-boot/u-boot/master/cmd/usb_mass_storage.c). **Found.**
- **Two devices:** `ums 0 mmc 0,1` is accepted. The source splits on commas ([line 83](https://raw.githubusercontent.com/u-boot/u-boot/master/cmd/usb_mass_storage.c)). Without `:`, each device is exposed whole. **Found.**
- **No cable, board reports cable detection:** the command prints "Please connect USB cable.", counts down from `UMS_CABLE_READY_TIMEOUT` ([`include/usb_mass_storage.h` line 14: 60 seconds](https://raw.githubusercontent.com/u-boot/u-boot/master/include/usb_mass_storage.h)), then returns **success** and boot goes on. ([lines 197–216](https://raw.githubusercontent.com/u-boot/u-boot/master/cmd/usb_mass_storage.c)). **Found** in source.
- **No cable, board does not report cable detection:** the weak default in [`drivers/usb/gadget/g_dnl.c` line 180–183](https://raw.githubusercontent.com/u-boot/u-boot/master/drivers/usb/gadget/g_dnl.c) returns `-EOPNOTSUPP`. That is not zero, so the wait is **skipped**, and the command serves forever. The Hardkernel defconfig has no abort key, so only a reset ends it. **Found** in source. **Not found**: whether the RK3326 board implements cable detection. This is the main risk (see Part 2).
- **Pulled cable during a run:** an error from the transfer ends the command with success ([lines 229–241](https://raw.githubusercontent.com/u-boot/u-boot/master/cmd/usb_mass_storage.c)). Whether a pulled cable gives that error on this hardware: **not tested**.
- Exit code on a missing device: the command returns failure, and boot goes on only if the script does not stop on errors. How hush handles that: **not found**.

### (e) Does `ums` need the device tree's `dr_mode` changed?

- The one project that makes the port a device (MTP, for dArkOS and dArkOSen) says it generates DTBs with Peripheral mode and switches to it ([Just-Luis/rk3326-darkos-mtp README, lines 6 and 22](https://github.com/Just-Luis/rk3326-darkos-mtp/blob/main/README.md#L6)). That is a Linux kernel change. It shows the port needs device mode for that tool. It is not proof for U-Boot.
- Whether U-Boot's `dwc2` driver reads `dr_mode` from the DTB on RK3326: **not found**. **Guessed**: a change is probably needed, because the port has to be a device for `ums`. Test on a handheld.

### Cable

Source: [Just-Luis README, line 11](https://github.com/Just-Luis/rk3326-darkos-mtp/blob/main/README.md#L11): a USB-A to USB-C cable; on R36S use the port marked OTG, not the DC port; USB-C to USB-C often does not show up. **Found**, from one project's notes (not tested here).

## Part 2: the module

File: `src/core/usb-boot.ts`. Tests: `test/usb-boot.test.ts`. Fixtures: `test/fixtures/usb-boot/`.

- `addCableBlock(text)`: adds one block after the first line. It only accepts a file whose first line is `odroidgoa-uboot-config` and which has the line `load mmc 1:1 ${loadaddr} Image`. Anything else is refused, and the text comes back unchanged.
- `removeCableBlock(text)`: takes the block out. The block must match the one the module adds, byte for byte. An edited block is refused.
- The block:

```
# >>> RK3326 Studio: share cards by cable >>>
# Added by RK3326 Studio. Does nothing unless the request file exists.
# To remove this block, put the original boot.ini back.
if fatsize mmc 1:1 rk3326-share-cards.req; then
ums 0 mmc 1
fi
# <<< RK3326 Studio: share cards by cable <<<
```

Why this shape:

- `fatsize` is in the U-Boot source ([`cmd/fat.c` line 22–23](https://raw.githubusercontent.com/u-boot/u-boot/master/cmd/fat.c)); no request file means the `if` is false and the block does nothing. `CONFIG_CMD_FAT=y` is in the Hardkernel defconfig ([line 621](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L621)).
- `ums 0 mmc 1` only shares the card the boot came from. The **second slot's number is not found**, so the block does not yet share both cards. The issue asks for both.
- `ums` takes a `0` for the USB controller. **Guessed** for RK3326.

Tests (18, all passing):

- Round trip (add, then remove) gives the same bytes, for both fixtures.
- Block position: after the header, before the first `setenv`.
- CRLF file: block uses CRLF, round trip exact.
- No final line break: round trip exact, still no final break.
- Adding twice is refused and unchanged. Removing with no block is refused. An edited block is not removed. A begin marker with no end is refused.
- Unknown files are refused and unchanged: empty file, plain text, right header without the load line, different header, one line with no break, mixed line endings, stray carriage returns.
- Break check: the header check was removed once; the test "a different header with the known load lines" failed. The check was put back and all 18 passed.

**Not done or not tested:**

- The U-Boot script was **not run**. No U-Boot sandbox or hush was available here. So: whether `if` and `fatsize` work in that U-Boot, whether `ums` returns on a missing cable on this board, and what happens on a missing command: **all not tested**.
- Fixtures for dArkOS, dArkOSen and arkos4clone are **missing**: the texts could not be fetched. Tests for them must be added when they are read. The two fixtures used have **no licence found**; they are used only in tests.
- Not connected to a button, a card or `handheld/app.sh`.
- The second card slot is not in the block (see above).

## Owner test on a handheld (do this by hand, once)

Risk: if the block is wrong, the handheld may not start. Keep the original card's `boot.ini`.

1. Write the system card in a card reader. Copy its `boot.ini` to your computer and keep the copy safe. This copy is the way back.
2. Use the module on the copy, or add the block by hand exactly as shown above. Put the copy on the card, not the original.
3. Make an empty file named `rk3326-share-cards.req` in the **start-up** partition (the small FAT one, not the games one). This is only for the test.
4. Put the card in the handheld, connect the cable (see below) and start it. It should share the card. Watch the screen for the message "Please connect USB cable" or the "Auto exit" count.
5. Remove the cable and let it start normally. Without a cable it should start in about a minute. Write down whether it hangs.
6. Delete the request file. Restart without the cable. It must start normally.
7. Stop. If anything hangs, do not try again: take the card out and put back the saved `boot.ini` with a card reader.
8. The way back, always: take the card out, put the saved `boot.ini` back with a card reader, and remove the request file if it is still there.

**Cable:** many MacBooks have only USB-C ports. You need a USB-A to USB-C cable (a USB-A port on the computer side, or a USB-C to USB-A adapter). USB-C to USB-C often does not show the handheld. Use the port marked **OTG** on the handheld (not the charging port).
