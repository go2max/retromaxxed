# 358: live view of the handheld's screen, and the handheld's own permission

**What it does.** The Screen picture tab has a "Live view" part. Start opens one SSH link and asks for a picture after
the last one has arrived, at most five a second. It shows the real rate and "games may run slower". It stops after
10 minutes, on a lost or hanging link, on a refusal, on Stop, when its tab is left, and at quit. The single picture uses
the same reader and link, so both follow the handheld's permission.

**Handheld side.** The screen "Let the computer see this screen" asks yes or no, then writes an end time 10 minutes ahead
to `/dev/shm/rk3326-studio-screen-allow`. Stop removes it, a restart clears `/dev/shm`, and removing the app removes it.
The reader refuses without the file, after its end time, and for a link or an oversized file.

**Files.** `handheld/screens/48-let-computer-see.sh`, `handheld/app.sh`, `handheld/screen-reader.py`,
`src/core/handheld-screen-reader.ts`, `src/core/handheld-screen-live.ts`, `src/main/tools/handheld-wifi-saves.ts`,
`live-part.tsx`, `styles.css` (hidden tab panels), `scripts/walk/live-view.mjs` and `fake-handheld.py`.

**Decisions.** One link per view; the permission is checked on every request, so Stop on the handheld ends the view.

**Faults found by the window walk, and fixed.**
- Hidden tool tab kept running: `.panel` set `display: grid` and overrode `hidden`, so the Tools panel stayed laid out
  and its live view kept polling after leaving the tab. Fix: `.panel[hidden] { display: none }`, and the live part stops
  when its section has no size. Walk step: "leaving the page: the handheld link is closed".

**Walk.** `scripts/walk/live-view.mjs` (run with `xvfb-run -a node`) passes 16 steps in the built app: refusal, single
picture, live rate and changing picture, save, stop, restart, permission taken back, connection cut, leaving and
coming back, quit with no process left. The handheld is a local sshd on 192.168.77.1 with the real reader's loop and
permission check; only the screen read is a made-up picture. The walk makes the loopback address and user `ark`
(the app always logs in as ark) and removes both at the end. The saved pairing is written in the app's data folder.

**Not done, not tested.** Not run on a real handheld. Mac and Windows not checked. Game speed and battery not measured.
Killing sshd also cut the reader (the walk kills the fake reader too); a real handheld's drop is not the same.

**If this breaks, look at** `permission_state` in `handheld/screen-reader.py`, `sshScreenLink` in
`src/core/handheld-screen-reader.ts`, `LiveView.loop` in `src/core/handheld-screen-live.ts`, and the `.panel[hidden]` rule.
