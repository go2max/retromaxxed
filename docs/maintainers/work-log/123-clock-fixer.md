# 123 Clock Fixer: set the clock from this card

**What it does.** One choice in the Handheld tab, off by default: "Set the clock from this card". Saving with it on writes the computer's time (UTC, whole seconds) as a `clock=` line in `settings.conf`. At each start, before the menu, the handheld sets its clock forward to that time, or to the last time a game ended if that is later. It never sets the clock backwards and never touches the hardware clock.

**Files.**
- `handheld/payload/boot.sh`: `clock_valid`, `clock_read_seen`, `clock_now`, `clock_set`, `clock_forget`, `apply_clock`, `clock_remove_line`. Called after `apply_timezone`. The `undo` case also removes the line and the state file.
- `handheld/payload/game-end.sh`: `record_clock_seen`, called at every game end, before the recording check.
- `src/core/handheld.ts`, `handheld-types.ts`: `setClock`, the `clock=` line, `BUILD_EPOCH`, state file removal on save.
- `src/main/handheld.ts`, `useHandheld.ts`: the setting goes through save and compare.
- `src/renderer/src/handheld/HandheldTab.tsx`, `Report.tsx`: the Clock section and the link to Backup.
- `test/handheld-clock.test.ts`: 16 tests.

**Decisions.**
- Refused: a saved time that is not digits (1 to 12), before 2024, or more than 5 years after `BUILD_EPOCH`. A refusal writes a note, never success.
- The result is checked: after `date -u -s`, the clock is read again. A clock that did not move gets a note.
- The state file is `state/clock-seen.txt`. It is written only when a game ends, only forward, and only when the choice is on.
- `date` is the only way to read or change the clock, so tests can replace it with a fake.
- `BUILD_EPOCH` is the time the app code starts, not a build date: the code has no build date. The 5-year margin covers the gap.

**What the build sources say about time (read 28 Dec 2026).** The dArkOS scripts `finishing_touches.sh`, `image_setup.sh` and `bootstrap_rootfs.sh` in <https://github.com/christianhaitian/dArkOS> name no fake-hwclock, chrony or RTC driver. They install NetworkManager and set `/etc/localtime` to New York. They do not name systemd-timesyncd either. Whether the image has it anyway, I couldn't tell from these files. So: no RTC is set up by the build, and the app does not rely on one.

**Not done.**
- The Wi-Fi route (#127) and the offline script route, the explanation screen, and the backup offer before a change. Only the choice and its warning are built.
- Not run on a handheld. Whether a power-off keeps the time is not tested, so the app says "close, not exact", not more.
- Not measured: the start-up cost. It is one small file read and one `date` call.

**Tested.** The 16 tests cover earlier, later, equal, damaged saved time, far future, damaged last-seen file, no permission to set, second start, game end, and Undo. Breaking the forward-only check made six of them fail.

**If this breaks, look at.** `apply_clock` in `boot.sh` first. Then `record_clock_seen` in `game-end.sh`. On the desktop side, `formatSettings` and `saveSettings` in `src/core/handheld.ts`.
