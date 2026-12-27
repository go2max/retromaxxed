# The handheld helper

A small set of scripts on the handheld that apply settings from the games card at every start, and a few
Tools-menu tools. The app writes the card side; the handheld runs the rest. Nothing is installed by the app itself
on the computer, and nothing runs on the handheld until someone runs the helper once from the Tools menu.

Status: written and tested in a fake root with fake `systemctl`, `amixer`, `aplay`, `date` and `cp`. **Not tried on a
real handheld yet.** See "Assumed, to try on a handheld" at the end.

## What goes on the card

Everything is inside the games partition (`/roms`, or `/roms2` on a second card).

| Path | Written by | What it is |
| --- | --- | --- |
| `tools/RK3326 Studio Helper.sh` | app, then runs once from Tools | the installer / remover |
| `tools/RK3326 Studio Leaderboard.sh` | helper | leaderboard, badges, "What next?" |
| `tools/RK3326 Studio Clean Up Last Played.sh` | helper | asks, then requests a clear of last-played |
| `rk3326-studio/settings.conf` | app | plain `key=value` lines, read, never run |
| `rk3326-studio/helper.json` | helper, at each start | version, system, screen, theme, time |
| `rk3326-studio/themes.conf` | app | which theme pictures can be swapped (`high` / `medium`) |
| `rk3326-studio/backgrounds/` | app | the pictures the helper rotates through (PNG or JPEG, 2 MB max) |
| `rk3326-studio/tags.json` | app | game tags, 2 MB max: `{"format":1,"tags":[{"id","name","color"}],"games":[{"path","tags":[ids]}]}`. Paths are from the games partition with `/` (`snes/Game.sfc`). A newer `format` is ignored. The version before the last save is kept in `.rk3326-studio/` |
| `rk3326-studio/state/` | boot stage | last picture, and temporary files |
| `/var/lib/rk3326-studio/` (root, 0700) | helper, boot stage | the undo list (`changes.tsv`) and originals of system files; not on the card |
| `rk3326-studio/games.jsonl` | game-end hook | quick exits (under 20 s): `{"v":1,"t","game","s","oom":false,"log"}`; a worked game after one: `{"v":1,"t","game","ok":true}` |
| `rk3326-studio/plays.jsonl` | game-end hook | one line per play of 20 s or more |
| `rk3326-studio/plays-totals.jsonl` | game-end hook | older plays, folded into one line per game |
| `rk3326-studio/badges.txt`, `what-next.txt` | app | first line is the app's marker; never shown or picked |
| `rk3326-studio/last-played-request` | Clean Up tool | asks the boot stage to clear last-played once |
| `rk3326-studio/handheld-changes.txt` | boot stage | plain lines of what the clear did |
| `.rk3326-studio/last-played/` | boot stage | dated copies of each gamelist before a clear; newest 3 kept |
| `.rk3326-studio/archive/backgrounds/` | app | pictures taken out of the list; never deleted |

`rk3326-studio/`, `.rk3326-studio/` and `tools/` are the only folders the helper and tools write to, on the card.

## Finding the games folder

The Tools menu runs the scripts from `/opt/system/Tools`, which is `/roms/tools` or `/roms2/tools` bind-mounted there.
So each script compares folders (`-ef`), not paths: `/roms2/tools` first, then `/roms/tools`; otherwise the folder above
the script. Tested with a symlink standing in for the bind mount.

## Escaped menu paths

The menu passes the game's path inside double quotes with the shell escapes still in it. The game-start hook uses the
literal path when it exists; otherwise it removes the backslash before each character the escaper adds, and uses that
if it exists; otherwise it stores the unescaped form. Tested by building the command as `Scripting.cpp` does and
running it through `sh -c`.

## On the handheld, as root (the helper uses `sudo -n`)

- `/usr/local/bin/rk3326-studio-boot`: the boot script (below).
- `/etc/systemd/system/rk3326-studio-before.service`: runs `rk3326-studio-boot before`, ordered before
  `emulationstation.service`, time limit 45 s. Both units have `RequiresMountsFor=/roms` (or `/roms2`).
- `/etc/systemd/system/rk3326-studio-volume.service`: runs `rk3326-studio-boot after`, after EmulationStation.
- Enables both services. Switches dArkOSen's `boot_volume.service` off while our start-up volume is set, and back on
  when it isn't (recorded, so removal puts it back).
- `/home/ark/.emulationstation/scripts/game-start/` and `game-end/`: `rk3326-studio.sh` hooks, run as user `ark`.
- Edits `es_settings.cfg` (screensaver keys) and `retroarch.cfg` / `retroarch32/retroarch.cfg` (log keys), key by
  key, keeping the old line of each key.
- Theme pictures: copies the chosen picture over each listed file, after saving the original once beside it as
  `name.rk3326-original.ext`.

## Boot script stages

- **Request first**: if `last-played-request` exists it is deleted at once, then the clear runs under a 15 s time
  limit, separately from the rest of start-up. A failed or killed clear cannot loop.
- **before** (before EmulationStation): takes the clear request if there is one; reads settings (missing, broken or over 4 KB means do nothing); switches
  dArkOSen's volume service off when needed; applies the theme picture for the rotation (`every-start`, or
  `every-day` which keeps a picture for one day and falls back to every start when the clock is before 2024); sets
  the slideshow screensaver when asked; sets RetroArch log keys when recording is on; writes `helper.json`.
  Turning a setting off, or changing theme, puts the originals back at the next start. The last step, when asked for,
  is the last-played clear (below), with a 15 s limit of its own.
- **after** (after EmulationStation): sets the start-up volume, after a 2 s wait like dArkOSen's. Softvol and dmixer
  as in `current_volume`; nothing for Bluetooth.
- **undo**: used by removal. Replays the journal backwards. Only the kinds and paths the app itself may change are
  accepted (the boot script, its units, the two hooks, the two tools, `es_settings.cfg`, the two `retroarch.cfg`, and
  pictures inside a `themes` folder). Anything else, a `..` or a link, is left in the journal and reported.

## Removal

The app sets `remove=1` in settings. The helper, run from the Tools menu, then:

1. disables the two services;
2. runs `undo`, which puts back every file, key and service recorded in the journal, newest first;
3. deletes the boot script, units, hooks and tools it added, and the folders it created if they are empty;
4. deletes its settings, status, theme list, and state. Pictures and play records are the person's data and stay.
5. deletes itself last.

If any change cannot be put back, the journal stays and the helper says so; running it again finishes.

## Game recording and play time

A stop in the middle of folding plays is safe. The fold writes a pending record first (the half it will fold, the
line count, and checksums of the totals and of the first line). The totals are saved, then the old lines are dropped,
each as one rename. The next run checks the checksums and finishes or undoes what was interrupted, so a play is
never counted twice and never lost (tested in each of the four states).

- Game start writes four lines to `/dev/shm`: wall-clock start (may be wrong), `/proc/uptime`, the suspend counter
  from `/sys/power/suspend_stats/success`, and the path.
- Length is `/proc/uptime` at the end minus at the start. **Sleep:** `/proc/uptime` is CLOCK_BOOTTIME and counts
  suspend time. CLOCK_MONOTONIC, which does not, is not exposed under `/proc`, so it cannot be read cheaply from a
  shell. Instead, if the suspend counter moved during a session, that session is not recorded as play.
- A play is recorded with `"t"` set to the start time, or `null` when that start was before 2024.
- `plays.jsonl` keeps up to 2 MB. Its oldest half is folded into `plays-totals.jsonl` first, and only then removed,
  so no play time is lost.
- Nothing is read from the kernel log, so out-of-memory kills are not reported.

## Clearing last-played

The Clean Up tool lists games with a play count, most recent first, asks, writes the request, and offers a restart.
At the next start, before EmulationStation, the boot stage removes only the `<playcount>` and `<lastplayed>` lines
of each `/roms*/*/gamelist.xml` and of `~/.emulationstation/recovery/`, except games in the play records. It works on
each `<game>` block separately, so kept blocks and everything else stay byte for byte. Before a file is changed, a
dated copy is kept (newest 3 per system). The result is written to a temporary name, checked (same number of games,
smaller file), then renamed. Each line removed is counted; a line is written to `handheld-changes.txt`.

## Leaderboard

Longest played, most sessions, total time, the badges, and "What next?" (one random line of `what-next.txt`; the
marker line is skipped; it only suggests). Reads only.

## Tests

- `test/handheld-script.test.ts`: install twice, boot stages, shell-looking settings, bad and huge settings, missing
  theme, removal to the exact tree (hashed), interruption at three points (the fake `systemctl` kills the helper),
  a full card (`cp` shim), 200 pictures under 2 s for the before stage, the game hooks' guards.
- `test/handheld-played.test.ts`: play lines, wrong clock, sleep, short runs, rotation with the sum of play time
  checked, leaderboard and what-next with marker lines, clear-up request and boot clear, one-line files, quotes,
  ampersands and accents, and 20 consoles with 10,000 games in the time limit.
- `test/themes.test.ts`, `test/handheld.test.ts`: the theme analyser on made-up themes (includes, variables,
  traversal, entities, one-line files), the engine's status and saves, pictures, and the archive alongside the
  change history.

Scripts are tested with bash on Linux. The engine tests run on any platform.

## Assumed, to try on a handheld

- The Tools menu runs `.sh` files with bash, without needing an execute bit on the card.
- `retroarch.cfg` keys and paths as in dArkOS; `log_dir` is `/dev/shm/rk3326-studio-log`.
- ES rewrites `es_settings.cfg` on exit only when the user changed a setting, so restoring screensaver keys from the
  menu is not overwritten.
- Theme files may be `.png` or `.jpg` in either case; EmulationStation loads a JPEG named `.png`.
- `/proc/uptime` and `/sys/power/suspend_stats/success` exist on these kernels (the suspend counter is optional: if
  it is missing, sleep cannot be seen).
- `dialog` and `/opt/inttools/gptokeyb` are present as in dArkOSen; without them the tools print text.
- `sudo -n` works for user `ark` in the Tools menu, as the other dArkOS tools use it.
