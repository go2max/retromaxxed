# 358: live view of the handheld's screen, and the handheld's own permission

**What it does.** The Screen picture tab has a "Live view" part. Start opens one SSH link and asks for a picture after
the last one has arrived, at most five a second. The page shows the real rate and the note "games may run slower".
It stops after 10 minutes, on a lost or hanging link, on a refusal, on Stop, when the page closes, and at quit.
The single picture uses the same reader and link, so both follow the same permission rule.

**Handheld side.** The screen "Let the computer see this screen" asks yes or no (default No), then writes an end time
10 minutes ahead to `/dev/shm/rk3326-studio-screen-allow`. Stop or leaving the screen removes it; a restart clears
`/dev/shm`; removing the app removes it (`remove_all`). The reader refuses without the file, after its end time, for a
link or an oversized file, and for an end time more than 10 minutes ahead.

**Files.**
- `handheld/screens/48-let-computer-see.sh`, `handheld/app.sh` (path, removal).
- `handheld/screen-reader.py`: `permission_state`, `serve` (one answer per newline).
- `src/core/handheld-screen-reader.ts`: `sshScreenLink`, one request at a time; `takePicture` on top.
- `src/core/handheld-screen-live.ts`: `LiveView` (gap, timeout, 10 minutes, rate, black pictures).
- `src/core/handheld-screen-picture.ts`: optional smaller picture for the live view.
- `src/main/tools/handheld-wifi-saves.ts`: `live-start`, `live-status`, `live-stop`, `stopLiveView`.
- `src/renderer/src/tools/handheld-wifi-saves/live-part.tsx`, shown from `screen-part.tsx`.
- Tests: `test/handheld-screen-live.test.ts`; reader, tool and screen-list tests updated.
- `data/help/wifi-saves.json`, `docs/maintainers/filling-in.md`.

**Decisions.**
- One link per view: the script is sent once, each request is one newline.
- The reader checks the permission on every request, so Stop on the handheld ends the view at the next picture.
- Pictures stay in memory; "Save the picture shown" writes the one on screen.

**Not done, not tested.**
- Not run on a real handheld; the kernel side is tested against a fake ioctl layer only.
- Not pressed in the running app; the window part is covered by tool tests, not clicked.
- No measured rate or game slow-down on a handheld.

**If this breaks, look at** `permission_state` and `serve` in `handheld/screen-reader.py`,
`sshScreenLink` in `src/core/handheld-screen-reader.ts`, and `LiveView.loop` in `src/core/handheld-screen-live.ts`.

**Checks.** tsc, build, the house test list, handheld app tests (except `handheld-tester`). Three tests failed once
under parallel load and passed alone. The permission screen ran under dash, busybox and bash. A deliberate break of
the expiry check failed a test; the file was restored.

**PR text (not opened).**

| Done when | Status |
|---|---|
| One picture of the menu and of a running game from a real handheld | Needs a real device (#305) |
| Live view at a usable rate, numbers written down | Cap of 5 a second tested; measured rate needs a device |
| Without the start on the handheld, nothing can be seen from outside | Met in tests: no file, the reader refuses before opening the screen |
| Works on Mac, Windows and Linux | Linux only here (#305) |
