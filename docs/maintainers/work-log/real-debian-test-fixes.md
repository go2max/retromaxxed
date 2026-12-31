# Real Debian test: fixes to the test (11 failures of 152)
## What it does
The by-hand GitHub run of `scripts/handheld-real-debian/run.sh` failed 11 checks. No app fault was found. The
three groups were wrong tests, in the test scripts only:

1. **Read-only and full card (6 failures).** The case ran the app's shipped file with the test's own dispatcher
   (install/remove only). Called with no argument, it printed "usage: install|remove" and exit 2. The case now runs
   the real main of the shipped app (`full.sh`). Buttons cannot be read in this container, so `dialog` is taken out
   of the test root for this case; the real main then prints its screen text. Install goes through the dispatcher,
   copied into the card's Tools folder (the app finds the card from the folder that holds it). This container has no
   exFAT driver, so the card image is ext4 with no reserved blocks (a NOTE line says so). The full-card step
   fills with small files until one is refused: one big write left 0.7 MB free, so the app's check was right to pass.
2. **Imitated old sshd (3 failures).** The app was right. The test host had a real sshd on port 22 (the runner).
   The container shares the host's network, so the app's port check found port 22 busy, left SSH off and wrote
   "Port 22 is in use". That is correct on a handheld. The imitation runs now use `--private-network`, as the
   SSH section already did, so the port check reads the container's own ports.
3. **SSH off leaves the root as it was (1 failure).** The only differences were `state/emulators.txt` and
   `state/emulators-cache.txt`, written at each start since 1.1.0 by the emulator probe (boot.sh, `probe_emulators`).
   The allow-list now names those two files exactly. Nothing else is allowed.
## Files
- `scripts/handheld-real-debian/run.sh`: passes the shipped app to the read-only case; `--private-network` on the
  imitation runs; the allow-list in the SSH-off check.
- `scripts/handheld-real-debian/readonly-case.sh`: takes four arguments (root, shipped app, dispatcher, work folder).
  Prints NOTE lines for facts that are not checks.

Decisions: no check was loosened except the allow-list in (3), and that list is now exact. No app change.
## Not done or not tested
- The full script was run here (bookworm root, systemd-nspawn, ext4 card image: no exFAT driver here).
- Ubuntu 19.10-like root: still not built. The old sshd is still an imitation.
- Screens with buttons (dialog + gptokeyb): not tried. Nothing was tried on a real handheld.
## If this breaks, look at
- The read-only case: `readonly-case.sh`. The app finds the card from the folder holding its Tools.
- The imitation: `run.sh`, section 5b. If it fails, check whether port 22 is busy in the container.
- The SSH-off check: `run.sh`, section 6. A new file under `roms/rk3326-studio/` shows up as a difference.
## For the coordinator
No app change. Tested: 12 house test files (248 tests), and the full real-Debian script here.
