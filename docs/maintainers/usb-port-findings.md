# USB port findings for #296 (handheld as card reader) and #334 (internet over USB)

What can be known from public source files, without a handheld. Read on 30 December 2026 with `curl` against `raw.githubusercontent.com` only. Nothing was run on a handheld, and no image (`.img`) was downloaded.

**"Not found" is an answer.** It means the file was not in the paths tried, or the file does not say.

Labels: **works** = the public source shows the feature is built in or set up. **doesn't** = the source shows it is off. **can't be known** = needs the real card, the real handheld or a file not public.

Short names used below:

- `KDEF-RG351` = `christianhaitian/linux`, branch `rg351`, `arch/arm64/configs/rg351p_tweaked_defconfig`. This is the kernel `build_kernel.sh` builds for `UNIT=rg351mp` (`build_kernel.sh` lines 16-22).
- `UBOOT-RG351MP` = `christianhaitian/RG351MP-u-boot`, `configs/odroidgoa_defconfig`. This is the U-Boot `image_setup.sh` builds for `UNIT=rg351mp` (lines 21 and 29).
- `ROCKNIX-K` = `ROCKNIX/distribution`, `projects/ROCKNIX/devices/RK3326/linux/linux.aarch64.conf` (branch `next`; `master` is the same file).

Kernel version: `christianhaitian/linux` branch `rg351`, `Makefile` lines 2-4: `VERSION = 4`, `PATCHLEVEL = 4`, `SUBLEVEL = 189`. That is 4.4.189, the same version the Just-Luis README gives.

## (a) Kernel: USB gadget and device mode (dArkOS / ArkOS, RK3326)

| Question | Answer | Status | Where (file, line, link) |
|---|---|---|---|
| Gadget framework in the kernel config | `CONFIG_USB_GADGET=y` | **works** (config level) | [KDEF-RG351 line 3223](https://raw.githubusercontent.com/christianhaitian/linux/rg351/arch/arm64/configs/rg351p_tweaked_defconfig) |
| DWC2 controller, host or dual role | `CONFIG_USB_DWC2=m`, `CONFIG_USB_DWC2_DUAL_ROLE=y`, host-only and peripheral-only both `not set` (lines 3102-3109). The driver is a **module**, so it must load at boot. | **works** (dual role, if the module loads) | KDEF-RG351 lines 3102-3109 |
| OTG core | `CONFIG_USB_OTG=y` | **works** | KDEF-RG351 line 3032 |
| Mass-storage gadget (kernel side, for a card reader without U-Boot) | `CONFIG_USB_CONFIGFS_MASS_STORAGE` **not set** (line 3261). `CONFIG_USB_MASS_STORAGE` **not set** (line 3281). `CONFIG_USB_F_MASS_STORAGE` not in file. | **doesn't**, unless the kernel is rebuilt | KDEF-RG351 lines 3261, 3281 |
| Mass-storage gadget on ROCKNIX (for comparison) | `CONFIG_USB_CONFIGFS_MASS_STORAGE=y` (line 4823), `CONFIG_USB_F_MASS_STORAGE=y` (line 4812) | **works** (ROCKNIX only) | [ROCKNIX-K line 4823](https://raw.githubusercontent.com/ROCKNIX/distribution/next/projects/ROCKNIX/devices/RK3326/linux/linux.aarch64.conf) |
| configfs | `CONFIG_CONFIGFS_FS=y` (line 4184) | **works** | KDEF-RG351 line 4184 |
| Network gadget: ECM, RNDIS (configfs) | `CONFIG_USB_CONFIGFS_ECM=y` (3256), `CONFIG_USB_CONFIGFS_RNDIS=y` (3258), `CONFIG_USB_F_ECM=m` (3247), `CONFIG_USB_F_RNDIS=m` (3250) | **works** (config level) | KDEF-RG351 lines 3247-3258 |
| Network gadget: `g_ether` / `usb_eth` and NCM | `CONFIG_USB_ETH=m` (3275), `CONFIG_USB_ETH_RNDIS=y` (3276), `CONFIG_USB_G_NCM=m` (3278) | **works** (config level) | KDEF-RG351 lines 3275-3278 |
| Serial gadget | `CONFIG_USB_CONFIGFS_SERIAL` not set (3252), `CONFIG_USB_G_SERIAL` not set (3282) | **doesn't** | KDEF-RG351 lines 3252, 3282 |
| Device tree: default `dr_mode` for the port | `usb20_otg` in the SoC file: `dr_mode = "otg"` (dual role) | **works** as the default | [px30.dtsi line 1194](https://raw.githubusercontent.com/christianhaitian/linux/rg351/arch/arm64/boot/dts/rockchip/px30.dtsi) |
| Board device trees: do they override `dr_mode`? | No. RG351MP, G350, RG351P and ODROID-GO2 files only set `status = "okay"`. | **found** (no override in these files) | [RG351MP DTS line 1163](https://raw.githubusercontent.com/christianhaitian/linux/rg351/arch/arm64/boot/dts/rockchip/rk3326-rg351mp-linux.dts), ODROID-GO2 line 1004, G350 line 970, RG351P line 793 |
| `dr_mode` in the DTB actually on a card | The DTB on the card is not public | **can't be known** without the card (`/boot/*.dtb`) | – |
| Which physical port is OTG, and which is the charging socket | The board DTS names a DC detect GPIO (`dc_det_gpio = <&gpio0 RK_PB3>`, line 1005) and `extcon = <&u2phy>` (line 1008). It does not name a connector. | **can't be known** from the DTS; see the R36S note below | [RG351MP DTS lines 1005-1008](https://raw.githubusercontent.com/christianhaitian/linux/rg351/arch/arm64/boot/dts/rockchip/rk3326-rg351mp-linux.dts) |
| R36S charging vs OTG port | "on R36S, use the **OTG** USB-C port, not the DC charging port" (one project's note, not checked against a board) | **found** as a claim, one source | [Just-Luis README line 11](https://raw.githubusercontent.com/Just-Luis/rk3326-darkos-mtp/main/README.md) |
| dArkOS kernel built in `build_kernel.sh` for RG351MP | `KERNEL_SRC="rg351"`, `DEF_CONFIG="rg351p_tweaked_defconfig"` (lines 16-17) for `UNIT=rg351mp`; the odroidgoA-4.4.y branch is used for `rgb10` and `rk2020` only (lines 4-7) | **found** | [dArkOS build_kernel.sh lines 4-22](https://raw.githubusercontent.com/christianhaitian/dArkOS/master/build_kernel.sh) |
| Kernel config that is actually in the built image | Not in the public files (no `/proc/config.gz`, no image) | **can't be known** without the handheld | – |

Notes:

- The defconfig is the **source** config for the branch. The built image may differ. Read `/proc/config.gz` on the handheld (step 1 below).
- Kernel-side network gadget (ECM/RNDIS/NCM) is **present in the config** on dArkOS. What is missing is only whether the port is in device mode at boot.

## (b) U-Boot: `ums`, `boot.ini`, USB gadget

| Question | Answer | Status | Where (file, line, link) |
|---|---|---|---|
| Which U-Boot dArkOS builds for RG351MP | `christianhaitian/RG351MP-u-boot`, then `./make.sh odroidgoa` (lines 21 and 29) | **found** | [dArkOS image_setup.sh](https://raw.githubusercontent.com/christianhaitian/dArkOS/master/image_setup.sh) |
| `make.sh odroidgoa` uses `configs/odroidgoa_defconfig` | Standard Rockchip `make.sh` convention. Not read in the script. | **found** as the likely path | [UBOOT-RG351MP make.sh](https://raw.githubusercontent.com/christianhaitian/RG351MP-u-boot/master/make.sh) |
| `CONFIG_CMD_USB_MASS_STORAGE` (`ums`) | `=y` | **works** (config level) | [UBOOT-RG351MP line 548](https://raw.githubusercontent.com/christianhaitian/RG351MP-u-boot/master/configs/odroidgoa_defconfig) |
| `CONFIG_CMD_USB` and `CONFIG_CMD_USB_SDP` | `CMD_USB=y` (546), `CMD_USB_SDP` **not set** (547) | **works** | UBOOT-RG351MP lines 546-547 |
| `CONFIG_USB_GADGET_DWC2_OTG` | `=y` | **works** (config level) | [UBOOT-RG351MP line 1202](https://raw.githubusercontent.com/christianhaitian/RG351MP-u-boot/master/configs/odroidgoa_defconfig) |
| `CONFIG_USB_GADGET_DOWNLOAD` | `=y` (line 1207) | **works** | UBOOT-RG351MP line 1207 |
| `CONFIG_CMD_ROCKUSB` | `=y` (line 534) | **works** (config level) | UBOOT-RG351MP line 534 |
| Hush shell, `itest`, `mw`, `fat`, FAT write | `HUSH_PARSER=y` (414), `CMD_MEMORY=y` (488), `CMD_ITEST=y` (554), `CMD_FAT=y` (621), `FS_FAT=y` (1284), `FAT_WRITE=y` (1285) | **works** (config level) | UBOOT-RG351MP lines 414, 488, 554, 621, 1284-1285 |
| `ums` command exists and its syntax | `U_BOOT_CMD(ums, 4, 1, ...)` with `<USB_controller> [<devtype>] <dev[:part]>`, example `ums 0 mmc 0` | **found**, but read from the **hardkernel** tree, not the RG351MP fork | [hardkernel cmd/usb_mass_storage.c line 242](https://raw.githubusercontent.com/hardkernel/u-boot/odroidgoA-v2017.09/cmd/usb_mass_storage.c) |
| `ums` with no cable detection (hang risk) | Not re-checked in the RG351MP fork. The hardkernel source is in `docs/usb-card-reader.md` part (d). | **can't be known** for this fork without a run | – |
| `boot.ini` format | RG351MP-U-Boot README sample starts with `odroidgoa-uboot-config`, uses `load mmc 1:1 ${loadaddr} Image` and mentions a `bootini` command | **found** as the format; **how U-Boot runs it is not found** | [UBOOT-RG351MP README lines 56-80](https://raw.githubusercontent.com/christianhaitian/RG351MP-u-boot/master/README) |
| `boot.ini` on dArkOS images | Not found in the paths tried. R36S clone card: `faul696/my-r36s-clone-arkos-files` `boot.ini` loads `mmc 1:1` and `rk3326-r35s-linux.dtb` (lines 17-22) | **not found** for dArkOS; one clone card only | [faul696 boot.ini](https://raw.githubusercontent.com/faul696/my-r36s-clone-arkos-files/main/boot.ini) |
| U-Boot device tree: `dr_mode` for the port | `&usb20_otg { status = "okay"; }` (line 896), no `dr_mode` line. Base file not fetched. | **can't be known** (base value not read) | [UBOOT-RG351MP arch/arm/dts/rg351mp-uboot.dts line 896](https://raw.githubusercontent.com/christianhaitian/RG351MP-u-boot/master/arch/arm/dts/rg351mp-uboot.dts) |
| Shipped U-Boot in an actual image | No image read | **can't be known** | – |
| `ums` on the R36S family | Same U-Boot family by README; the R36S image not read | **can't be known** | – |

## (c) What the two projects do

**Just-Luis/rk3326-darkos-mtp** (dArkOS / dArkOSen, kernel 4.4.189, G350 and R36S):

- Puts the port in **device mode** by writing a second DTB with `dr_mode = "peripheral"`, and keeps a host DTB for OTG Wi-Fi ([install script lines 146-152](https://raw.githubusercontent.com/Just-Luis/rk3326-darkos-mtp/main/Install%20USB%20MTP.sh); README line 6). It sets the `otg_port` node to `okay` too (line 153).
- Reads the mode back from `/proc/device-tree/usb@ff300000/dr_mode` (line 201).
- Gives **RNDIS + MTP** (README lines 3-5). RNDIS is the network part that #334 needs. The install script's own header says it targets "dArkOS (4.4.189) & DavOS (5.10)" (line 2), so DavOS is also claimed.
- Says USB-C to USB-C often does not enumerate; use USB-A to USB-C (README line 11).
- Not tested here. These are the project's own claims.

**ROCKNIX** (RK3326 build, kernel 7.1.2 config):

- Kernel side has DWC2 dual role, configfs ECM/RNDIS/NCM, and **mass storage gadget** (lines 4727-4823 of the config above).
- Its RK3326 bootloader script picks a U-Boot file by `boot.scr` or `boot.ini` ([update.sh lines 29-32](https://raw.githubusercontent.com/ROCKNIX/distribution/next/projects/ROCKNIX/devices/RK3326/bootloader/update.sh)).
- How it exposes the cards over USB on RK3326 (recovery or U-Boot `ums`): **not found**. The RK3326 device tree is not in the paths tried.

## Read-only checks on a real handheld (for the owner, not run here)

Each line only reads. Run them over SSH or a terminal on the handheld.

1. Kernel config (if the file exists): `zcat /proc/config.gz | grep -E 'CONFIG_USB_DWC2|CONFIG_USB_GADGET=|CONFIG_USB_CONFIGFS_(ECM|RNDIS|MASS_STORAGE)=|CONFIG_USB_ETH=|CONFIG_USB_G_NCM='`
2. Port mode the kernel is using: `cat /proc/device-tree/usb@ff300000/dr_mode` (or `cat /sys/firmware/devicetree/base/usb@ff300000/dr_mode`). Expect `otg`, `host` or `peripheral`.
3. Gadget controller present: `ls /sys/class/udc` (empty means no device-mode controller is bound).
4. DWC2 module loaded: `lsmod | grep -i dwc2`
5. configfs mounted: `ls /sys/kernel/config/usb_gadget` (an error means it is not mounted)
6. DTB on the card, read only: `ls -l /boot/*.dtb` and `cat /boot/boot.ini`. If `fdtget` is installed: `fdtget -t s /boot/<dtb name from boot.ini> /usb@ff300000 dr_mode`.
7. Card devices: `lsblk -o NAME,LABEL,SIZE,TYPE` (shows which block device is the SD card).
8. U-Boot, only with a serial cable the owner already has: at the U-Boot prompt, `version` and `help ums`. Do not run `ums` on a test card.

## Recommendation

**#334 (internet over USB): worth building, on the Linux side, not in U-Boot.**

- The dArkOS kernel config already has ECM and RNDIS built in or as modules (see the table in (a)), and one published project already uses RNDIS on the same G350 and R36S boards.
- The only missing piece is device mode. That is a DTB `dr_mode` change, with a reboot. Keep it as a documented, undoable step, like the Just-Luis install script, and keep the original DTB.
- Build it first, after check 2 above shows the handheld can be put in device mode. Plan the test: a Mac and a Windows PC, one handheld with no Wi-Fi, pull the cable, next start normal.

**#296 (cards over USB): worth building only through U-Boot `ums`, and only after two checks pass.**

- The kernel side has no mass-storage gadget on dArkOS (`CONFIG_USB_CONFIGFS_MASS_STORAGE` not set). So `ums` in U-Boot is the only route without rebuilding the kernel. ROCKNIX has the kernel option, but it is a different system.
- Before building the request block on a real card, check: (1) `help ums` works on the handheld's U-Boot, and (2) the U-Boot reads `boot.ini` at all (the README says a `bootini` command exists, but how U-Boot runs the file was not found). If either check fails, the block does nothing on that system.
- The hang risk in `ums` with no cable detection stays until a real handheld is tested.
- The current module in `src/core/usb-boot.ts` is consistent with these findings and is not connected to the app.

## (d) NetworkManager on dArkOS (for #334, read 30 December 2026)

Two public dArkOS sources, read with `curl` from `christianhaitian/dArkOS`, branch `master`:

- `bootstrap_rootfs.sh` line 71 installs `network-manager` (with `sudo`, `ssh` and the rest). Line 78 runs `systemctl enable NetworkManager`. **So NetworkManager is installed and enabled. No `udhcpc` and no `dhclient` is installed by this line.**
- `finishing_touches.sh` lines 125 to 132: adds `[keyfile] unmanaged-devices=interface-name:p2p0;interface-name:ap0` to `NetworkManager.conf`. **`usb0` is not in that list**, so usb0 should be managed by NetworkManager by default (most likely; not seen on a handheld).
- Lines 136 to 143: a polkit rule that lets members of the `netdev` group control NetworkManager without `sudo` (`subject.isInGroup("netdev")`). Line 114 disables `polkit` as a service; whether the rule still applies was not checked.
- The app does not edit `NetworkManager.conf` and does not restart the service. It uses NetworkManager when it runs, and falls back to udhcpc or dhclient otherwise.

## Files read

- dArkOS: `build_kernel.sh`, `build_rg351mp.sh`, `build_deps.sh`, `image_setup.sh`, `Makefile`, `README.md` (all under [christianhaitian/dArkOS, master](https://github.com/christianhaitian/dArkOS))
- Kernel: `christianhaitian/linux` branch `rg351`: `rg351p_tweaked_defconfig`, `Makefile`, `rk3326-rg351mp-linux.dts`, `rk3326-odroidgo2-linux.dts`, `rk3326-g350-linux.dts`, `rk3326-rg351p-linux.dts`, `px30.dtsi`. The branch `odroidgoA-4.4.y` `odroidgoa_tweaked_defconfig` was also read: it has the same USB lines.
- U-Boot: `christianhaitian/RG351MP-u-boot` (`configs/odroidgoa_defconfig`, `make.sh`, `README`, `arch/arm/dts/rg351mp-uboot.dts`); `hardkernel/u-boot` `odroidgoA-v2017.09` (`cmd/usb_mass_storage.c`).
- Projects: `Just-Luis/rk3326-darkos-mtp` (`README.md`, `Install USB MTP.sh`, `Switch USB Host-Peripheral.sh`); `ROCKNIX/distribution` (`projects/ROCKNIX/devices/RK3326/...`).
- R36S-family READMEs and one boot.ini: `djparentx/dArkOSen-R36S`, `southoz/dArkOSRE-R36`, `reppard/r36s-v20-arkos4clone` (line 83 confirms "Rockchip U-Boot ignores `boot.ini`"), `faul696/my-r36s-clone-arkos-files`.

Not found: `build_u-boot.sh` / `build_uboot.sh` in dArkOS; the RK3326 device trees and boot.scr in ROCKNIX (paths tried returned 404); any dArkOS or ArkOS `boot.ini`; any dArkOS image or card file.
