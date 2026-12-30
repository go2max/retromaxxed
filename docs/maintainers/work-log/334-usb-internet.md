# 334: Use the computer's internet over USB

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*

A screen in the handheld app, **Use the computer's internet**. Off by default, for one start only. It makes a USB network device (ECM for Mac and Linux, RNDIS for Windows), asks the computer for an address by DHCP, and says "Connected" only when a ping to 1.1.1.1 or 8.8.8.8 was answered. Stop, B, leaving the screen, and every failure take everything back in reverse order.

Files: `handheld/screens/47-computer-internet.sh`, `test/handheld-computer-internet.test.ts` (39 tests on a fake root), the menu test in `test/handheld-script.test.ts`, the screen order in `test/handheld.test.ts`, the page count in `test/guide-links.test.ts`, `docs/guide/computer-internet.md`.

Decisions:
- Nothing persistent: state in `/run`, configfs, and NetworkManager's in-memory connection (`save no`: a restart leaves nothing). No boot.ini, device tree or system file.
- State is written before each change, so a half-way failure is still undone.
- Fixed made-up MACs (`02:4b:33:00:00:01` and `…:02`).
- Wi-Fi's route is never touched: a default route is added only when there is none.
- dArkOS installs and enables NetworkManager (`bootstrap_rootfs.sh` lines 71 and 78), so NetworkManager is used first when it runs: an in-memory connection `rk3326-studio-usb` (`save no`, `autoconnect no`, route metric 900, no DNS change). Its checks use `ping -I usb0`, which works because NetworkManager gives usb0 its own default route. Without it: udhcpc, then dhclient, with our own address and route (host-route checks).

Not done, not tested: a real handheld, any computer, DNS, and whether the port is in device mode (the screen says so if not). libcomposite is not in the findings file; the screen checks for it. If the app is killed rather than stopped, the gadget stays until restart or the next start.

If this breaks, look at `uin_check`, `uin_start` and `uin_stop` in the screen file, and the fakes at the top of the test file (`FAKE_SLEEP` plays the kernel).

Done when (#334): finding per system written down, partly (no handheld yet); internet through a Mac and a Windows computer, needs a real handheld (#305); cable pulled or next start leaves everything as before, met by tests.
