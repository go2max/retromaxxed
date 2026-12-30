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
| dArkOSRE | **found** | [southoz/dArkOSRE-R36 `files/BOOT/boot.ini`](https://github.com/southoz/dArkOSRE-R36/blob/main/files/BOOT/boot.ini) (not copied into this repo; see the fixtures README) | `mmc 1:1` on every load line ([line 10](https://github.com/southoz/dArkOSRE-R36/blob/main/files/BOOT/boot.ini#L10), [11](https://github.com/southoz/dArkOSRE-R36/blob/main/files/BOOT/boot.ini#L11), [13](https://github.com/southoz/dArkOSRE-R36/blob/main/files/BOOT/boot.ini#L13)). **Guessed** that mmc 1 is the SD card: the file does not say. | `load mmc 1:1 ${loadaddr} Image`, then `uInitrd`, then the `.dtb`, then `booti` |
| dArkOSen | **not found** | The README says the DTB selector is in `/boot` and was borrowed from dArkOSRE ([djparentx/dArkOSen-R36S README, line 17](https://github.com/djparentx/dArkOSen-R36S/blob/main/README.md#L17)). The file was not found at the paths tried. | – | – |
| dArkOS | **not found** | Not found at the paths tried. | – | – |
| arkos4clone | **not found** | The install guide says to copy `boot.ini` and two `.dtb` files from `consoles/<device>/` ([arkos4clone wiki, "Manual Configuration"](https://github.com/lcdyk0517/arkos4clone/wiki/Installation)). The file itself was not fetched: the path in a search result returned 404. | – | – |
| ROCKNIX | not applicable | Not read. Its RK3326 bootloader script ([update.sh lines 29-32](https://raw.githubusercontent.com/ROCKNIX/distribution/next/projects/ROCKNIX/devices/RK3326/bootloader/update.sh)) only names `boot.scr` and `boot.ini`; their contents are not in the repo files read. | – | – |

Extra fixture (not one of the four systems), a community clone card: [faul696/my-r36s-clone-arkos-files `boot.ini`](https://github.com/faul696/my-r36s-clone-arkos-files/blob/main/boot.ini), same header and `mmc 1:1` loads ([line 1](https://github.com/faul696/my-r36s-clone-arkos-files/blob/main/boot.ini#L1), [line 19](https://github.com/faul696/my-r36s-clone-arkos-files/blob/main/boot.ini#L19)).

**The panel picker.** dArkOSRE and dArkOSen have a "DTB selector" that lives in `/boot` ([dArkOSen README, line 60](https://github.com/djparentx/dArkOSen-R36S/blob/main/README.md#L60)). How it picks a file (copies a `.dtb`, or edits `boot.ini`) is **not found**. Whether it uses buttons is **not found**.

### (c) How ROCKNIX's recovery mode works

- The ROCKNIX page says: "On most devices, hold Volume Down while device boots." and "Your PC should now see all your handheld storage devices as USB mass storage." ([rocknix.org/play/add-games, text lines 6325 and 6328–6336](https://rocknix.org/play/add-games/)). The page says "RK3566 only" next to the note about connecting the cable before starting (line 6320). It does **not** name RK3326 for recovery, so the claim that it works on RK3326 is **guessed**.
- On the RP5 (SD865) the choice is a GRUB menu entry (same page, line 6328). That is not the RK3326 path.
- How the RK3326 build does it (U-Boot command, script or kernel) is **not found**: the ROCKNIX build files were not reachable.

### (d) What `ums` does without a cable, with a pulled cable, and with two devices

Source read: this family's own file, U-Boot `odroidgoA-v2017.09` (the same branch as the defconfig above). Not the U-Boot in any image: **not found**.

- Syntax and help: `ums <USB_controller> [<devtype>] <dev[:part]>`; example `ums 0 mmc 0` ([`cmd/usb_mass_storage.c` line 242–245](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/usb_mass_storage.c#L242)). **Found.**
- **Two devices:** `ums 0 mmc 0,1` is accepted: the source splits the list on commas ([line 70](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/usb_mass_storage.c#L70)). Without `:`, each device is shown whole. **Found.** The block does not use this (see below).
- **No cable, board reports cable detection:** prints "Please connect USB cable.", counts down from `UMS_CABLE_READY_TIMEOUT` = 60 ([`include/usb_mass_storage.h` line 16](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/include/usb_mass_storage.h#L16)), then returns success ([`cmd/usb_mass_storage.c` lines 187–206](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/usb_mass_storage.c#L187)). **Found.**
- **No cable, board does not report cable detection:** the weak default in [`drivers/usb/gadget/g_dnl.c` lines 173–176](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/drivers/usb/gadget/g_dnl.c#L173) returns `-EOPNOTSUPP`. That is not zero, so the wait at line 187 is skipped, and the loop `while (1)` at [line 214](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/usb_mass_storage.c#L214) serves until an error. The defconfig has no abort key ([`CMD_UMS_ABORT_KEYED` not set](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig)). **Found** in source. **Not found:** whether the RK3326 board implements cable detection (the board file for odroidgo2 was not reachable). **This is the main hang risk.** Only a reset ends a hang.
- **Pulled cable during a run:** a transfer error ends the command with success ([lines 217–230](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/usb_mass_storage.c#L217)). Whether a pulled cable gives that error on this hardware: **not tested**.
- Exit code: `ums` returns failure when it cannot start (for example a bad device name, [line 145–160](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/usb_mass_storage.c#L145)). The request block below does not depend on this.

**Remaining risk of the request block:** this old U-Boot writes to the start-up partition **once per request**. Each share rewrites the request file to `0` (see Part 2). Nothing else is written.

### (e) Does `ums` need the device tree's `dr_mode` changed?

- The one project found in these sources that makes the port a device (MTP, for dArkOS and dArkOSen) says it generates DTBs with Peripheral mode and switches to it ([Just-Luis/rk3326-darkos-mtp README, lines 6 and 22](https://github.com/Just-Luis/rk3326-darkos-mtp/blob/main/README.md#L6)). That is a Linux kernel change. It shows the port needs device mode for that tool. It is not proof for U-Boot.
- Linux side, found in the kernel source (see [usb-port-findings.md](maintainers/usb-port-findings.md)): the SoC default is `dr_mode = "otg"` ([px30.dtsi line 1194](https://raw.githubusercontent.com/christianhaitian/linux/rg351/arch/arm64/boot/dts/rockchip/px30.dtsi)), and the board files for RG351MP, G350, RG351P and ODROID-GO2 do not override it. So the default is dual role, not host-only, in the kernel. The DTB on a card is not public.
- Whether U-Boot's `dwc2` driver reads `dr_mode` from the DTB on RK3326: **not found**. The U-Boot device tree sets `&usb20_otg { status = "okay"; }` with no `dr_mode` line ([rg351mp-uboot.dts line 896](https://raw.githubusercontent.com/christianhaitian/RG351MP-u-boot/master/arch/arm/dts/rg351mp-uboot.dts)); its base file was not read. **Guessed**: a change may be needed, because the port has to be a device for `ums`. Test on a handheld.

### Cable

Source: [Just-Luis README, line 11](https://github.com/Just-Luis/rk3326-darkos-mtp/blob/main/README.md#L11): a USB-A to USB-C cable; on R36S use the port marked OTG, not the DC port; USB-C to USB-C often does not show up. **Found**, from one project's notes (not tested here).

## Part 2: the module

File: `src/core/usb-boot.ts`. Tests: `test/usb-boot.test.ts`. Fixtures: `test/fixtures/usb-boot/` (two short texts written for the tests; see its README for the originals we looked at).

- `addCableBlock(text)`: adds one block after the first line. It only accepts a file whose first line is `odroidgoa-uboot-config` and which has the line `load mmc 1:1 ${loadaddr} Image`. Anything else is refused, and the text comes back unchanged.
- `removeCableBlock(text)`: takes the block out. The block must match the one the module adds, byte for byte. An edited block is refused.

The block, as added:

```
# >>> RK3326 Studio: share cards by cable >>>
# Added by RK3326 Studio. Acts only when the request file holds the byte 1.
# To remove this block, put the original boot.ini back.
if fatload mmc 1:1 0x02000000 rk3326-share-cards.req 1; then
if itest.b *0x02000000 == 0x31; then
mw.b 0x02000000 0x30 1
if fatwrite mmc 1:1 0x02000000 rk3326-share-cards.req 1; then
ums 0 mmc 1
fi
fi
fi
# <<< RK3326 Studio: share cards by cable <<<
```

What each line relies on, checked in this family's source (`odroidgoA-v2017.09`):

- `fatload` (`fatload <interface> <dev:part> <addr> <filename> [bytes]`): [`cmd/fat.c` lines 41–42](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/fat.c#L41) names it and sends it to `do_load`. The return value is 1 on read failure and 0 on success ([`fs/fs.c` lines 560–575](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/fs/fs.c#L560)). Needs `CONFIG_CMD_FAT=y` ([defconfig line 621](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L621)) and `CONFIG_FS_FAT=y` ([line 1284](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L1284)). **Found.** Note: the block reads the file to `0x02000000` before the kernel is loaded there; that is safe only because the kernel is loaded after this block runs.
- `itest.b *0x02000000 == 0x31`: `itest` is in the defconfig ([line 554](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L554)); `itest.b` is the byte width and `*addr` reads the value at an address ([`cmd/itest.c` lines 173–203](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/itest.c#L173) and the `'*'` handling in `binary_test`). It returns `!value`, so **0 means true** ([line 201](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/itest.c#L201)). **Found**, read from source; the `*` form was not run.
- `mw.b addr value count`: `mw` is in `cmd/mem.c` ([line 1122](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/mem.c#L1122)) with `[.b, .w, .l, .q] address value [count]` ([line 1125](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/mem.c#L1125)). Needs `CONFIG_CMD_MEMORY=y` ([defconfig line 488](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L488)). **Found.**
- `fatwrite <interface> <dev[:part]> <addr> <filename> [<bytes>]`: [`cmd/fat.c` lines 101–152](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/cmd/fat.c#L101). Needs `CONFIG_FAT_WRITE=y` ([defconfig line 1285](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L1285)). **Found.**
- **Can `fatwrite` overwrite an existing one-byte file?** Yes, in this source: when the name exists it updates the directory entry, clears the file's FAT chain and writes again ([`fs/fat/fat_write.c` lines 985–1005](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/fs/fat/fat_write.c#L985)). So a power cut in the middle of that write can lose the request file. A lost file means no share, and a normal start. **Found**, and the risk is stated.
- **`&&`, `||`, `if`, `fi` in this hush** (`common/cli_hush.c`): `if` is a reserved word ([line 2388](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/common/cli_hush.c#L2388)); `&&` and `||` are parsed as chain operators ([lines 3075–3095](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/common/cli_hush.c#L3075)). The block uses only `if`/`then`/`fi`, no `&&`. Each command sets `last_return_code` to 0 or 1 ([lines 1902–1908](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/common/cli_hush.c#L1902)). A plain line that fails does not stop the lines after it, so a leftover non-zero code does not stop the normal boot. **Found** in source; the script was **not run**.
- **Not found:** how `boot.ini` itself is run (by hush or by a simpler parser). The RG351MP U-Boot README shows the same header and loads, and says to run a `bootini` command to write the file ([README lines 56-80](https://raw.githubusercontent.com/christianhaitian/RG351MP-u-boot/master/README)). That shows the format, not the parser. The block needs hush. The defconfig has `CONFIG_HUSH_PARSER=y` ([line 414](https://github.com/hardkernel/u-boot/blob/odroidgoA-v2017.09/configs/odroidgoa_defconfig#L414)), but whether `boot.ini` goes through it was not shown.
- `ums 0 mmc 1`: runs only after the request is set to `0` and written back. The second slot's number is not found, so only the boot card is shared. `0` as the USB controller is guessed for RK3326.

**Why this is safe against a leftover request:** the request is used up before sharing starts. If the card has the request but a later step fails, the byte is already `0` or the write failed, and the next start does not share. The only case that can hang is `ums` itself with no cable detection (see (d)), and that happens once per request, not at every start.

Tests (23, all passing):

- Round trip (add, then remove) gives the same bytes, for both sample files.
- Block position: after the header, before the first `setenv`.
- The request is read and checked first; the write to `0` comes before `ums`; `ums` sits inside the write-succeeded condition.
- The block uses no variables; three `if` lines and three `fi` lines.
- CRLF file: block uses CRLF, round trip exact. No final line break: round trip exact.
- Adding twice is refused and unchanged. Removing with no block is refused. An edited block is not removed. A begin marker with no end is refused.
- Unknown files are refused and unchanged: empty file, plain text, right header without the load line, different header, one line with no break, mixed line endings, stray carriage returns.
- Break check 1: the header check was removed once; the test "a different header with the known load lines" failed. Restored, all passed.
- Break check 2: `ums` was put before the write; two order tests failed. Restored, all passed.

**Not done or not tested:**

- The U-Boot script was **not run**. No U-Boot sandbox or hush here, and no handheld. So the `if`/`fatload`/`fatwrite` chain, a missing command, and a missing cable are **not tested**.
- Fixtures for dArkOS, dArkOSen and arkos4clone are missing: their texts could not be fetched.
- The sample fixtures are written for these tests, not copies of anyone's files.
- Not connected to a button, a card or `handheld/app.sh`.
- The second card slot is not in the block.

## Owner test on a handheld (do this by hand, once)

Risk: if the block is wrong, the handheld may not start. Keep the original card's files.

1. Write the system card in a card reader. Copy **all the files** on the start-up partition (the small FAT one) to your computer, not only `boot.ini`. Keep that copy safe. This copy is the way back.
2. Add the block by hand, exactly as shown in Part 2, to the copy on the card. Do not change any other line.
3. Make a file named `rk3326-share-cards.req` in the **start-up** partition (not the games one). Its content must be exactly the one character `1` (no line break, no spaces). This is only for the test.
4. Put the card in the handheld, connect the cable (see below) and start it. It should show "Please connect USB cable" or the "Auto exit" count, and the computer should see the card. Eject the card on the computer **before** you turn the handheld off or unplug the cable.
5. If it hangs: hold the power button to turn it off, then start it again **without** the cable. It must start normally by itself. If it does not, take the card out and put the saved files back with a card reader (step 8).
6. Unplug the cable and start again. The request file now holds `0`, so it must start normally with no sharing. Write down what you saw at each step.
7. Stop. Do not try again until the result is written down.
8. The way back, always: take the card out, copy the saved start-up files back with a card reader, and check the request file is gone or holds `0`.

**Turning off while sharing** can break files being copied: if the handheld is switched off while the computer is writing, the file being written can be cut short or lost. Eject the card on the computer first, every time.

**Cable:** many MacBooks have only USB-C ports. You need a USB-A to USB-C cable (a USB-A port on the computer side, or a USB-C to USB-A adapter). USB-C to USB-C often does not show the handheld. Use the port marked **OTG** on the handheld (not the charging port).
