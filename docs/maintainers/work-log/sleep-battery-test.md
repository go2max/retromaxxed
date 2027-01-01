# Battery and sleep readings on the handheld

## What it does
- **Facts for the project** also lists the battery's values, the sleep modes, the time asleep since the last start, and
  the newest 5 sleep tests.
- New screen **Sleep and battery test**: the first visit writes down the charge and the clocks, the second says how long
  the handheld slept, what the battery lost, and asks about the game and its save. One line per test in
  `rk3326-studio/sleep-tests.txt`.
- **Play time no longer counts time asleep.** The game hooks ask for the seconds asleep since the start (boot clock minus
  monotonic clock, `python3`) before and after a game, and take the difference off. Before, only the suspend counter was
  looked at, which 4.4 kernels most likely don't have. Without `python3` it works as before. Old records are not changed.

## Why
To know, before anyone plans an own system, whether sleep is a real problem on these handhelds. Refs #305.

## Files
- `handheld/screens/55-facts.sh` (readings, POSIX sh), `handheld/screens/56-sleep-test.sh` (the screen, bash).
- `handheld/payload/game-start.sh`, `game-end.sh` (play time).
- `test/handheld-facts.test.ts`, `test/handheld-sleep-test.test.ts`, `test/handheld-played.test.ts`.

## Decisions and why
- Time asleep is uptime minus the monotonic clock. `/sys/power/suspend_stats` came with Linux 5.4, and these handhelds
  often have 4.4, so that counter is only the second choice.
- Nothing runs while the handheld sleeps or plays, so the test uses no battery itself.
- No rate under 60 minutes or with the charger in: the battery gives whole percents only.
- The battery's maker, model and serial number are never read.
- `HELPER_VERSION` stays 1.1.0: the last release shipped 1.0.0.

## Not done or not tested
- Not run on a real handheld. Only the made-up folders in the tests.

## If this breaks, look at
`facts_battery_dir` and `facts_awake` in `55-facts.sh`, `sleep_measure` in `56-sleep-test.sh`, and
`asleep` in `game-start.sh` and `game-end.sh`.
