# 40 Starting brightness

**What it does.** A starting brightness (20 to 100 %) can be set on the Handheld page, next to the starting volume. The handheld sets the screen's backlight to that share of its maximum at each start, after the menu is up. Taking it away, or removing the app, puts the old value back.

**The finding (where the brightness comes from).**
- ArkOS and dArkOS write the brightness straight to the backlight in sysfs, `/sys/class/backlight/backlight/brightness`. Their update scripts read that value, set it to 255 while they work, and write the saved value back on every failure path. Source: `https://github.com/christianhaitian/arkos/blob/main/Update-RGB20PRO.sh` and `https://github.com/christianhaitian/darkos-updates/blob/v07262026/dArkOSUpdate.sh`.
- The hotkeys (hold R3, press Up or Down) change the same file while a game or the menu runs. ArkOS's hotkey list is on its FAQ page: `https://github.com/christianhaitian/arkos/wiki/Frequently-Asked-Questions---RK2023` (I read this in a search excerpt, not the full page).
- I found no place where either system saves the brightness and restores it at boot. So the app's start-time write is a guess about what the firmware does after it. It is not confirmed.

**Decisions.**
- The start-time write is the same route as the volume: a line `brightness=` in `settings.conf`, read by `boot.sh`. It is set after the volume.
- The lowest value is 20 %, enforced in three places: the slider (min 20), the desktop read (20 to 100 only) and the boot script (`2[0-9]|[3-9][0-9]|100`).
- The value is a share of the file `max_brightness`, rounded up, so 20 % is never below 20 %.
- Only one backlight folder is used. Zero or two, or a missing or damaged maximum or current value, means nothing is set and the card is told in `handheld-changes.txt`.
- The old value is journalled (kind `bright`) before the write; undo and "taken away" write it back. An unreadable settings file changes nothing and puts nothing back.
- The page says that the hotkeys still work and that the value has not been checked on a real handheld.

**Files.** `src/core/handheld-types.ts` (optional `startupBrightness`), `src/core/handheld.ts` (read, write, check), `src/main/handheld.ts` (IPC check), `src/renderer/src/handheld/HandheldTab.tsx` (slider), `src/renderer/src/handheld/useHandheld.ts` (changed check), `handheld/payload/boot.sh` (`set_brightness`, `brightness_back`, `brightness_file`, the `bright` journal kind), `test/handheld-brightness.test.ts`.

**Not done, not tested.**
- Not seen on a real handheld. Whether the value is still there after the menu and the game start is the question for #305.
- A write that fails (for example a read-only file on a real board) is handled in code and reported, but no test makes the write fail; root ignores file modes in the test.
- No "never raise above the current value" rule: that rule is about the speaker on clones, not the screen.

**If this breaks, look at.** `set_brightness` in `handheld/payload/boot.sh`, and `brightness` in `parseFull` in `src/core/handheld.ts`. A screen that stays dark or too bright after a start points at the start stage running after another process.

**Tests.** `npx vitest run test/handheld-brightness.test.ts`. The shell tests need Linux and are skipped elsewhere.
