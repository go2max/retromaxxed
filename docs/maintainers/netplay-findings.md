# Netplay findings for "Play together" (issue #128)

Written from the public sources only. Nothing here was run on two handhelds. Anything that depends on a real device is marked **not tried on two handhelds yet**.

## What dArkOS does

Source: `scripts/netplay.sh` (https://github.com/christianhaitian/dArkOS/blob/master/scripts/netplay.sh) and `scripts/arkos_ap_mode.sh` (https://github.com/christianhaitian/dArkOS/blob/master/scripts/arkos_ap_mode.sh). The default branch is `master`; the raw files are at https://raw.githubusercontent.com/christianhaitian/dArkOS/master/scripts/netplay.sh and https://raw.githubusercontent.com/christianhaitian/dArkOS/master/scripts/arkos_ap_mode.sh. Read on 31 December 2026.

**Menu names (as the script shows them, in this order when no AP support is missing):**

| Menu entry (exact text) | What it does |
|---|---|
| "Host an adhoc Netplay Session" | Turns the handheld into an access point (`arkos_ap_mode.sh Enable <core>`), then starts RetroArch with `-H` (host). Not shown when the Wi-Fi adapter has no AP mode. |
| "Connect to an adhoc Netplay Session" | Scans for an SSID named `ArkOS_AP_<core>` and joins it, then starts RetroArch with `--connect=192.168.1.1`. |
| "Spectate an adhoc Netplay Session" | Same as connect, flagged as spectator. |
| "Game Share Mode" | Copies the current game from host to client over SSH (`rsync`). This copies a game file between handhelds. The RetroMaxxed page does not do this. |
| "Start without NetPlay" | Starts the game normally. |
| "Settings" | AP channel and 2.4 / 5 GHz choice. |

**Facts about the connection:**

- The host is a fixed address, `192.168.1.1`, on the handheld's own access point (`ip addr add 192.168.1.1/24 dev wlan0` in `arkos_ap_mode.sh`). The client connects to that address only.
- The access point uses a fixed passphrase that the script sends to `nmcli`. It is not copied here. Changing the default login does not change the script's access point passphrase.
- `hostapd` and `dnsmasq` run for the access point. The access point gets a 2.4 GHz channel picked by `LessBusyChannel` when the adapter has no 5 GHz band.
- Game Share uses `sshpass` with the default `ark` login (see #127) and `rsync`.

**Checks the script does:**

- Checks that a Wi-Fi adapter exists (`ip a | grep wlan0`).
- Checks AP support (`iw list | grep "* AP"`).
- **No checksum of the game file.**
- **No emulator or core version check.**
- **No check that the two handhelds run the same system.**

**Router.** `netplay.sh` has no route for a home router. Its only host address is `192.168.1.1` on the handheld's own access point. A router path is **not found** in dArkOS's own scripts.

## What RetroArch itself requires (libretro docs)

Sources: https://docs.libretro.com/guides/netplay-faq/ and https://docs.libretro.com/guides/netplay-getting-started/ .

- "Same RetroArch version, same core version, and the same exact content." (FAQ, "What do you need for RetroArch netplay to work?")
- The host accepts connections on **TCP 55435**. RetroArch asks the router for it with UPnP and does not check it worked. A manual port forward is the fallback.
- Client error "Failed to Initialize Netplay" usually means the wrong IP, or the host has not started hosting.
- Host error "Port Mapping Failed" usually means UPnP did not work.
- Netplay is not link-cable play. Pokémon trades work only with gpSP (GBA wireless adapter) and MelonDS DS, per the FAQ.
- Cores that work for netplay: any core with save states, in practice. PSX, N64, Dreamcast, GameCube, Wii and 3DS are said not to work. GB, GBC, GBA and PSP are not supported, except GB/GBC same-game through TGB-Dual and SameBoy.

## Where the two agree and where they differ

| Point | dArkOS | RetroArch | Our app |
|---|---|---|---|
| Same game file | Not checked | Required (same exact content) | Checksum, on both cards |
| Same core and version | Not checked | Required | Read only where a file says it; otherwise "can't tell" |
| Wi-Fi adapter | Checked by the script | Not stated | Read from the Wi-Fi light file |
| Host address | Fixed 192.168.1.1 on the AP | Any reachable IP | Hotspot route only |
| Router route | Not found | Yes (port 55435) | Listed as not tried |

## What the app compares

The handheld writes `rk3326-studio/state/emulators.txt` (RetroArch and the netplay cores, with size and SHA-256). The core list is a choice made in the app, not taken from dArkOS: dArkOS's `netplay.sh` takes the core from the frontend. Check it on a handheld.

## What is still unknown

- Whether a dArkOS handheld reports its RetroArch version to a file we can read. Not found.
- Whether the router route works with dArkOS's RetroArch build. Not tried on two handhelds yet.
- How much lag two handhelds show over their own access point. Not tried on two handhelds yet.
- Whether Game Share on a RetroMaxxed card would need the same SSH login. Not tried on two handhelds yet.
