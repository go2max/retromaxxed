# 123 Clock Fixer: the routes and the backup gate

**What it does.** Before a save that turns on "Set the clock from this card", the app now stops and shows a panel: "Before you change the clock". It says a real-clock game can change, asks for a save backup, and says nothing has changed yet. The buttons are "Go to Backup", "Not now" and "Save and set the clock". Nothing is written until the last one. The Clock section also explains the two ways to set the time.

**Files.**
- `src/renderer/src/handheld/HandheldTab.tsx`: the panel, the Save button check, the route text in the Clock section.
- `src/renderer/src/handheld/text.ts`: `clockTurningOn` and `CLOCK_WARNING_TEXT`.
- `src/renderer/src/handheld/handheld.css`: panel and route styles.
- `test/handheld-clock-gate.test.ts`: 5 tests for the off-to-on check.

**Decisions.**
- The gate sits on Save, not on the checkbox. The clock changes only when the card is saved, so that is the point before any change. Ticking the box alone changes nothing.
- The script route is not built again. The card choice already is the script: the handheld app runs it from its own menu at each start. A second script would duplicate it.
- The Wi-Fi route is explained, not built. dArkOS's package list names `systemd-timesyncd` (line 88 of `needed_packages.txt`, <https://raw.githubusercontent.com/christianhaitian/dArkOS/e15a55d21c179338f93b5bb81a0ed5b4e3f868e4/needed_packages.txt>). That service sets the clock from the network. The earlier note in `123-clock-fixer.md` said the build names no time service; that was wrong for the package list. Whether it is switched on at boot is not known from source.
- The panel scrolls into view when it opens, because the save bar is sticky and would hide it.

**Not done.**
- The explanation is one short block, not a separate screen.
- Timezone (#33) and the backup itself (#15) were already merged; this only links to them.
- Not run on a handheld. The power-off and "time is correct after each route" lines need a real device (checklist #305).

**Tested.** 5 new tests, plus the existing clock, settings and handheld tests. Breaking the check so it always asked made 2 of the 5 fail. Screenshots at 1080px light and 640px dark were taken in the real app with the sample card. The panel is above the save bar.

**If this breaks, look at.** the Save button's `onClick` in `HandheldTab` (the `clockOn` branch), then `clockTurningOn` in `text.ts`.
