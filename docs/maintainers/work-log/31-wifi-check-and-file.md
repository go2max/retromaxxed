# 31: Wi-Fi check and the Wi-Fi network file

## What it does

- **Check (handheld start):** the handheld app looks at its wireless devices at each start. It reads only `/sys`, loads no driver and switches nothing on. It writes one word (built in, USB adapter, none, or unknown), the time and the model to `rk3326-studio/wifi-check.txt`. It runs after the menu is up and looks up to 6 times over 10 seconds, because drivers and adapters can appear late. (A background job in the stage before the menu is ended by systemd, so it would often have written nothing.)
- **Check (desktop):** the card report and the Handheld page show the answer: shape, word, colour, and the day. An answer older than the card's last start is shown with "before this card's last start", never as certain.
- **Network file:** a tool, "Wi-Fi for the handheld", writes `tools/wifikeyfile.txt` with `ssid="..."` and `pass="..."`. It shows a preview (dots, with Show), then writes through the change system, so History can undo it. "Use this computer's network name" fills in the name only.

## Files

- `handheld/payload/boot.sh`: `probe_wifi`, called last in `after_stage`.
- `handheld/app.sh`: removal also deletes the check file.
- `src/core/wifi-check.ts`, `src/core/handheld.ts`, `src/core/handheld-types.ts`: reading and judging the check.
- `src/core/wifi-file.ts`, `src/core/computer-wifi.ts`: the file rules and the computer's network name.
- `src/main/tools/wifi-file.ts`, `src/main/handheld.ts`, `src/preload/handheld-api.ts`: the window's actions.
- `src/renderer/src/handheld/WifiBadge.tsx`, `src/renderer/src/tools/wifi-file/tool.tsx`: the screens.
- Tests: `test/wifi-check.test.ts`, `test/wifi-file.test.ts`.

## Decisions

- The check file is parsed strictly. A damaged file is "couldn't read it", never "none".
- The password is held only in the screen's memory until it is sent, then cleared. The change record stores the file's checksum and size, not its text, so undo needs no copy.
- Format and moment of the importer come from the ArkOS and dArkOS public FAQs (file name, `roms/tools`, two lines, deleted after success). The importer scripts themselves could not be read from here.
- Limits (8 to 63 characters, no quote or backslash, no spaces at the ends) are ours, to stay safe. They are not from the firmware.
- The `.nogood` name after a refusal comes from the issue. It is not confirmed on a handheld.

## Not done or not tested

- No real handheld. Nothing has been checked on a device: connection, the file's removal, and the `.nogood` name are open.
- Known networks, reading the password from the computer, and folding Wi-Fi settings away on handhelds without Wi-Fi are not in this change.
- Windows and macOS name reading is tested with fake command output only.
- Two-card setups: the file goes in the tools folder of the card in the reader. Which folder the firmware reads was not confirmed.

## If this breaks, look at

- Wrong word on the card: `probe_wifi` in `handheld/payload/boot.sh`, and `readWifi` in `src/core/handheld.ts`.
- "Couldn't read" on a good card: `parseWifiCheck` in `src/core/wifi-check.ts`.
- Write refused: `checkWifiInput` and `wifiWriteProblem` in `src/core/wifi-file.ts`.
