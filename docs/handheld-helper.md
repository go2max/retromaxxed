# The handheld app

A small set of scripts on the handheld that apply settings from the games card at every start, and a few
Tools-menu tools. The app writes the card side; the handheld runs the rest. Nothing is installed by the app itself
on the computer. It is one app, shown as one entry in the handheld's Tools menu. Nothing runs on the handheld until someone opens that entry once.

Status: written and tested in a fake root with fake `systemctl`, `amixer`, `aplay`, `date` and `cp`. **Not tried on a
real handheld yet.** See "Assumed, to try on a handheld" at the end.

## What goes on the card

Everything is inside the games partition (`/roms`, or `/roms2` on a second card).

| Path | Written by | What it is |
| --- | --- | --- |
| `tools/RetroMaxxed.sh` | desktop app, then the handheld, from the Tools menu | the handheld app: install, menu, update, remove |
| `rk3326-studio/settings.conf` | app | plain `key=value` lines, read, never run |
| `rk3326-studio/helper.json` | start-up script, at each start | version, system, screen, theme, time |
| `rk3326-studio/themes.conf` | app | which theme pictures can be swapped (`high` / `medium`) |
| `rk3326-studio/backgrounds/` | app | the pictures the start-up script rotates through (PNG or JPEG, 2 MB max) |
| `rk3326-studio/collections/<name>.list` | app | one list per collection: `format=1`, `name=`, optional `tag=`, then card paths (`snes/Game.sfc`). The start-up script writes the menu's `custom-<name>.cfg` from it (full `/roms` or `/roms2` paths) and turns it on in `es_settings.cfg`. Removing a list moves it to `.rk3326-studio/archive/collections/` |
| `rk3326-studio/collections-notes.txt` | start-up script | what the last start did with the lists (left-out games, clashes, changed files); written only when it changes |
| `rk3326-studio/tags.json` | app | game tags, 2 MB max: `{"format":1,"tags":[{"id","name","color"}],"games":[{"path","tags":[ids]}]}`. Paths are from the games partition with `/` (`snes/Game.sfc`). A newer `format` is ignored. The version before the last save is kept in `.rk3326-studio/` |
| `rk3326-studio/sleep-tests.txt` | Sleep and battery test screen | one plain line per finished test, newest 20: date, minutes, time asleep, charge before and after, the game and its save. The newest 5 go into `facts-for-project.txt` |
| `rk3326-studio/state/sleep-test.txt` | Sleep and battery test screen | the first visit of a running test (`format=1`, clocks, charge, the kernel's random id of this start). Removed when the result is saved |
| `rk3326-studio/state/` | boot stage | last picture, and temporary files |
| `/var/lib/rk3326-studio/` (root, 0700) | handheld app, start-up script | the undo list (`changes.tsv`) and originals of system files; not on the card |
| `rk3326-studio/games.jsonl` | game-end hook | quick exits (under 20 s): `{"v":1,"t","game","s","oom":false,"log"}`; a worked game after one: `{"v":1,"t","game","ok":true}`. A game on the other games folder adds `"root":"roms2"` (or `"roms"`) at the end |
| `rk3326-studio/plays.jsonl` | game-end hook | one line per play of 20 s or more; the same `"root"` field as above when the game is on the other folder |
| `rk3326-studio/plays-totals.jsonl` | game-end hook | older plays, folded into one line per game and root (the same path on two cards is two lines) |
| `rk3326-studio/badges.txt`, `what-next.txt` | app | first line is the app's marker; never shown or picked |
| `rk3326-studio/find-index.tsv` | Find a game screen | its list of games, for the search and the duplicates. Rebuilt only when a console folder or a gamelist changed; the first line is its marker. A game row has its size and a save flag ("-" for both when the name has a tab) |
| `rk3326-studio/duplicates.conf` | Find duplicates screen | the region and language to keep first (chosen on the handheld; an empty value is "no preference"), and the "one per game" switch: `region=`, `language=`, `one_per_game=` |
| `rk3326-studio/settings.conf` (`region=`, `language=`) | written by the desktop | the region and language from this computer, used by Find duplicates when duplicates.conf has no answer. A value the lists do not have is ignored, and the handheld asks |
| `rk3326-studio/duplicates-request.txt` | Find duplicates screen | copies to put away or bring back, one per line: `put` or `back`, root (`home` or `other`), folder, file. The start-up stage uses it, then removes the lines it did |
| `rk3326-studio/duplicates-put-away.tsv` | start-up stage | the games this app hid: `P` lines (root, folder, file, time). Only a game that was not hidden before is here |
| `rk3326-studio/duplicates-backup/` | start-up stage | a copy of a gamelist before the app changes it (newest 3 per folder) |
| `rk3326-studio/last-played-request` | Clean up Last Played screen | asks the start-up script to clear last-played once |
| `rk3326-studio/handheld-changes.txt` | boot stage | plain lines of what the clear did |
| `rk3326-studio/menu-full-request` | put here by hand (an empty file) | with menu mode Kid, after 5 starts this file turns Kid off and sets Full; then choose Full, then Kid again, on the computer to turn it back on |
| `.rk3326-studio/last-played/` | boot stage | dated copies of each gamelist before a clear, on the home card; newest 3 per list. A list on the other games card is named with its folder (`roms2-snes.<time>.xml`). A copy is never written over an earlier one |
| `.rk3326-studio/archive/backgrounds/` | app | pictures taken out of the list; never deleted |

`rk3326-studio/`, `.rk3326-studio/` and `tools/` are the only folders the handheld app writes to, on the card.

## Finding the games folder

The Tools menu runs the scripts from `/opt/system/Tools`, which is `/roms/tools` or `/roms2/tools` bind-mounted there.
So each script compares folders (`-ef`), not paths: `/roms2/tools` first, then `/roms/tools`; otherwise the folder above
the script. Tested with a symlink standing in for the bind mount.

## Two games cards

On dArkOSRE, Tools can stay on the system card while the games are on a second card. The home folder (the card with
Tools) keeps the settings, pictures, state and records, as before. The games are found at each run, never stored, so a
card can be added or taken out in the menu:

- The other folder (`/roms2`, or `/roms` when Tools is on `/roms2`) is used only when it is a real folder (not a link),
  it holds at least one console folder, and, where `mountpoint` is there, it is mounted. An empty mount folder with the
  card out reads as "no games card": nothing is read from it or written into it. When both names are the same folder,
  one is used.
- A game is recorded with its path under the folder it is in (`snes/Game.sfc`). A game on the other folder adds
  `"root":"roms2"` (or `"roms"`) to its line. A line without the field is on the home card, so old records still work.
  The app reads a line with an unknown field as before.
- The leaderboard, What next and Clean up Last Played look in the gamelists of each folder that is there. Titles come
  from the gamelist of the folder the game is on, and fall back to the path.
- The units wait only for the home folder (`RequiresMountsFor`). Nothing waits for the second card at start-up.
- A clear that was asked for waits for the second card only when `/etc/fstab` names it (a line whose second field is
  `/roms2`, or `/roms` on a second card). It checks twice a second for up to 8 seconds. Without a request there is no
  wait. If the card is still not there, the clear goes on with what is there, and `handheld-changes.txt` says
  "the games card was not in, so its lists were not changed".
- A folder is a mounted games card only when `mountpoint -q` answers within 2 seconds (no answer means not mounted).
  Test roots can name a stand-in with `RK3326_STUDIO_TEST_MOUNTPOINT`, honoured only when the test root is set.
- Status shows two lines: where the settings are ("this card, with Tools") and where the games are.
- In the desktop app, a record with a `root` is read as a game on the other games partition (when there are two).

## Escaped menu paths

The menu passes the game's path inside double quotes with the shell escapes still in it. The game-start hook uses the
literal path when it exists; otherwise it removes the backslash before each character the escaper adds, and uses that
if it exists; otherwise it stores the unescaped form. Tested by building the command as `Scripting.cpp` does and
running it through `sh -c`.

## What the Tools entry does

The first time, it shows one short screen, asks yes or no, installs, and says the settings take effect at the next start.
After that it opens its menu. Everything is for the d-pad and two buttons: B or Escape always goes back, and nothing asks
for typing.

- **Leaderboard**: the five longest-played games, the five with most sessions, the total time.
- **Badges**: the badges the desktop app wrote.
- **What next?**: one random suggestion (it never starts a game). Another one, or Back.
- **Clean up Last Played**: lists the games, asks, writes the request, and offers a restart.
- **Find a game**: type letters (one press each), see the games whose names contain them, grouped by console with counts. Choose a console to show only it, or Browse by letter with no typing. Names come from gamelist.xml, else the file name. Shows where a game is in the menu's list; starting a game from here is not done. The last search is kept until the screen closes. Reads only, apart from its index file. With "One per game" on, copies that are not kept are left out.
- **Find duplicates**: copies of one game, by name and tags, with the rules the computer uses (`handheld/awk/` and `data/duplicate-rules.json`, written into the app at build time). Shows the copy to keep (a save first, then the region order or the chosen region). "Put away" hides the other copies (no save) in the menu at the next start, through the gamelist's hidden tag. "Put away games" brings them back. Nothing is deleted. Removing the app brings every put-away game back.
- **Status**: the version, the start-up volume, backgrounds, screensaver, recording, and the last start. Settings are
  changed in the desktop app.
- **Update**: only shown when the copy on the card is newer than the installed start-up script.
- **Remove**: asks first, and No is the default. Everything the app changed is put back. Pictures and play records stay.

If `settings.conf` has `remove=1`, the app asks about removal first. Without dialog, the app prints the text and leaves
everything as it is.

## Buttons and screen

The app starts its own button reader (gptokeyb, with a key file it writes to `/dev/shm`) before the first dialog, and
stops it on every way out, including a killed run. The key file maps B and Back (Select) to Escape, as the system's own
map does not. The screen is set to the 20 by 10 font (64 by 24 on the 640 by 480 screen), the size is measured with
`stty size`, and boxes fit it: at most 60 by 16. With no gptokeyb, the app shows one message that times out and leaves.
Any dialog exit other than OK, Cancel, Escape or the extra button ends the app; no screen loops without a press.

## Adding a screen

The app is one file, built from `handheld/app.sh` and the files in `handheld/screens/`, joined in file-name order.
To add a screen, for example search:

1. Create `handheld/screens/60-search.sh` with a function (`screen_search`) and one entry line at the end:
   `screen_entry "Search" screen_search`. Use the `ui_*` helpers in `app.sh` (`ui_msg`, `ui_yesno`, `ui_menu`,
   `ui_textbox`), and write any text to a file in `$FS/dev/shm` first.
2. Keep the screen to the d-pad and two buttons, within 60 columns by 18 rows, and return on every back path.
3. The build and the test "builds one app ... one entry line per screen" pick it up with no other change.
4. Add a test that opens the menu through the fake dialog and reaches the screen (see `test/handheld-script.test.ts`).

## On the handheld, as root (the app uses `sudo -n`)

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
  the slideshow screensaver when asked; sets `/etc/localtime` to the time zone asked for (see the work log for issue 33);
  sets RetroArch log keys when recording is on; writes `helper.json`.
  Turning a setting off, or changing theme, puts the originals back at the next start. The last step, when asked for,
  is the last-played clear (below), with a 15 s limit of its own.
- **after** (after EmulationStation): sets the start-up volume, after a 2 s wait like dArkOSen's. Softvol and dmixer
  as in `current_volume`; nothing for Bluetooth.
- **undo**: used by removal. Replays the journal backwards. Only the kinds and paths the app itself may change are
  accepted (the boot script, its units, the two hooks, the two tools, `es_settings.cfg`, the two `retroarch.cfg`,
  `/etc/localtime` for the time zone, and pictures inside a `themes` folder). Anything else, a `..` or a link, is left in the journal and reported.

## Removal

The app sets `remove=1` in settings, or the person chooses Remove in the menu. The app, opened from the Tools menu, then:

1. disables the two services;
2. runs `undo`, which puts back every file, key and service recorded in the journal, newest first;
3. deletes the boot script, units, hooks and tools it added, and the folders it created if they are empty;
4. deletes its settings, status, theme list, state, the SSH request and answer files, and the change notes (`handheld-changes.txt`). Pictures and play records are the person's data and stay.
5. deletes itself last.

If any change cannot be put back, the journal stays and the app says so; opening it again finishes.

Removal does not undo a Clean up Last Played: those counts stay cleared. The dated copies stay in
`.rk3326-studio/last-played/` on the home card.

## Game recording and play time

A stop in the middle of folding plays is safe. The fold writes a pending record first (the half it will fold, the
line count, and checksums of the totals and of the first line). The totals are saved, then the old lines are dropped,
each as one rename. The next run checks the checksums and finishes or undoes what was interrupted, so a play is
never counted twice and never lost (tested in each of the four states).

- Game start writes four lines to `/dev/shm`: wall-clock start (may be wrong), `/proc/uptime`, the suspend counter
  from `/sys/power/suspend_stats/success`, and the path.
- Length is `/proc/uptime` at the end minus at the start. **Sleep:** `/proc/uptime` is CLOCK_BOOTTIME and counts
  suspend time. So both hooks ask `python3` for the seconds asleep since the handheld started (CLOCK_BOOTTIME minus
  CLOCK_MONOTONIC), and the difference is taken off. The start hook asks in the background, so a game never waits for
  it (`/dev/shm/rk3326-studio/asleep`). Without that answer, a session during which the suspend counter moved is not
  recorded. The counter came with Linux 5.4: on a 4.4 kernel without `python3`, sleep cannot be seen.
- A play is recorded with `"t"` set to the start time, or `null` when that start was before 2024.
- `plays.jsonl` keeps up to 2 MB. Its oldest half is folded into `plays-totals.jsonl` first, and only then removed,
  so no play time is lost.
- Nothing is read from the kernel log, so out-of-memory kills are not reported.

## Save copies

Off unless "Keep a second copy of each save on the card" is on in the desktop app. Then the last 5 versions of each save
are kept in `rk3326-studio/save-copies/` (an index and one file per version, named by a counter). They are made at the end
of a game (in the background, every save checked) and at start (200 saves in turn, so a start stays short). An empty or too big save is not copied. A much smaller save is kept as a copy beside the good one,
and the good copy is never pushed out. Each copy has a record (`.sha`) that the desktop app and a bring-back check. "Bring back a save" in the app puts one back and keeps the save that was there. Turning copies off asks whether
to delete them; only that folder is removed. See `boot.sh` (`copy_saves`, `restore_copy`).

## Clearing last-played

The Clean up Last Played screen lists games with a play count, most recent first, asks, writes the request, and offers a restart.
At the next start, before EmulationStation, the boot stage removes only the `<playcount>` and `<lastplayed>` lines
of each `/roms*/*/gamelist.xml` and of `~/.emulationstation/recovery/`, except games in the play records. It works on
each `<game>` block separately, so kept blocks and everything else stay byte for byte. Before a file is changed, a
dated copy is kept on the home card (newest 3 per list; `roms2-` names a list on the other games card). A copy is never
written over an earlier one: a second one in the same second gets `-2`, `-3`. If the copy cannot be made, that list is
left unchanged. **Remove does not undo a clear.** The counts stay cleared, and the dated copies stay in
`.rk3326-studio/last-played/` on the home card, so a list can be put back from one by hand. The result is written to a temporary name, checked (same number of games,
smaller file), then renamed. Each line removed is counted; a line is written to `handheld-changes.txt`.

## Test this handheld

A screen of the same app (`handheld/screens/60-tester.sh`), so one menu entry as before. Three pages in order: buttons
and sticks (live; Start goes on), full-screen colours (a press goes to the next), and one tone (A heard, B not heard).
Select and Start together ends it at any time; 30 seconds without a press ends it too. Any button held for 2 seconds
goes on. The keyboard is not read (gptokeyb turns B into Escape). Unknown button names show as "Other button". It
needs `evtest` and `timeout` and a dArkOS joystick under `/dev/input/by-path`; without them one sentence says so.
Each run writes `rk3326-studio/handheld-test.txt` on the card, in the app's folder, with what was seen and what was
skipped. The tone plays at the current volume; the app never raises it. Not tried on a real handheld.

## Sleep and battery test

`handheld/screens/56-sleep-test.sh`, with the readings in `55-facts.sh`. Two visits, and nothing runs in between. Time asleep is
`/proc/uptime` (counts sleep) minus `CLOCK_MONOTONIC` (does not), which needs `python3`. Without it, the suspend counter
only says whether it slept at all; without both, "time asleep not known". A changed `boot_id` means the handheld was
switched off or restarted, and then no time is given. A rate is only given after 60 minutes, and not with the charger in.
Not tried on a real handheld.

## Leaderboard

Longest played, most sessions, total time, the badges, and "What next?" (one random line of `what-next.txt`; the
marker line is skipped; it only suggests). Reads only. Each game is shown with its title from its own folder's gamelist.

## Tests

- `test/handheld-find.test.ts`: Find a game in bash against a fake root with a fake dialog: counts, consoles, browse, names with quotes, `$`, backticks, accents and Japanese, broken and linked gamelists, the second card, unchanged card, and 5,000 games.
- `test/handheld-script.test.ts`: install twice, boot stages, shell-looking settings, bad and huge settings, missing
  theme, removal to the exact tree (hashed), interruption at three points (the fake `systemctl` kills the helper),
  a full card (`cp` shim), 200 pictures under 2 s for the before stage, the game hooks' guards.
- `test/handheld-two-cards.test.ts`: the same path on both cards, the root field, titles from each card, empty and
  linked second folders, the card taken out at play end and in the middle of a clear, switching cards, Remove, and the
  desktop reader with two partitions.
- `test/handheld-played.test.ts`: play lines, wrong clock, sleep, short runs, rotation with the sum of play time
  checked, leaderboard and what-next with marker lines, clear-up request and boot clear, one-line files, quotes,
  ampersands and accents, and 20 consoles with 10,000 games in the time limit.
- `test/themes.test.ts`, `test/handheld.test.ts`: the theme analyser on made-up themes (includes, variables,
  traversal, entities, one-line files), the engine's status and saves, pictures, and the archive alongside the
  change history.

The suites that run the scripts are Linux-only: the scripts are written for the handheld's bash 5, and macOS ships bash 3.2 with different awk, sed and stat. The engine tests, the bundle checks, and the test that reads a saved sample of the hooks' real output run on all three systems.

## Assumed, to try on a handheld

- The Tools menu runs `.sh` files with bash, without needing an execute bit on the card.
- `retroarch.cfg` keys and paths as in dArkOS; `log_dir` is `/dev/shm/rk3326-studio-log`.
- ES rewrites `es_settings.cfg` on exit only when the user changed a setting, so restoring screensaver keys from the
  menu is not overwritten.
- Theme files may be `.png` or `.jpg` in either case; EmulationStation loads a JPEG named `.png`.
- `/proc/uptime` and `/sys/power/suspend_stats/success` exist on these kernels (the suspend counter is optional:
  it is only used when `python3` gives no answer).
- For the sleep test: the battery is in `/sys/class/power_supply` with the type `Battery`, `python3` is there, and a short
  press of the power button sleeps.
- `dialog` and `/opt/inttools/gptokeyb` are present as in dArkOSen; without them the app prints text and changes nothing.
- `sudo -n` works for user `ark` in the Tools menu, as the other dArkOS tools use it.
