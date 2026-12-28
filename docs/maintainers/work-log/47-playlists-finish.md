# 47: Multi-disc playlists, hiding the single discs

## What it does
Finds games split over discs (`Game (Disc 1).cue`, `Game (Disc 2).cue`) and makes one `.m3u` per game.
Now it also hides the single-disc entries in the console's `gamelist.xml`, so the handheld menu shows only the playlist.
The playlist and the menu change are one change in History, so one Undo reverses both.

## Files
- `src/core/disc-playlists.ts`: scan. Reads `gamelist.xml` once per console folder and works out which discs would be hidden (`hidePlan`). `hideInList` makes the text change. `readGameList` tells missing, unreadable and ok apart.
- `src/core/gamelist-edit.ts`: adds `hidden` to the tags it knows. Nothing else changed.
- `src/main/tools/disc-playlists.ts`: apply. Re-reads the card, then puts playlist and `gamelist.xml` edits in one `applyEdits` call per games partition.
- `src/renderer/src/tools/disc-playlists/tool.tsx`: checkbox "Also hide the single-disc entries" (on by default), per-set note, result lines.
- `test/disc-playlists.test.ts`: six new tests for hiding.

## Decisions and why
- Hiding never adds a `gamelist.xml` entry. A disc without one is said so on screen and left showing. Adding a bare entry would be a guess about what the menu should show.
- A list that can't be read (too big, not valid UTF-8, a link) is reported as "couldn't be read". It is never called missing or fine.
- The list is read again at apply time, and the edit checks its original bytes (SHA-256). If it changed since the preview, nothing is written.
- If hiding one disc fails, its playlist is still made and the window says the disc still shows. The playlist works without the hide.
- Only the `hidden` tag of existing entries changes. Comments, CRLF line endings and other entries keep their bytes.
- The save warning now says a disc's save exists and the playlist may use another save name.

## Not done or not tested
- Not tested on a real handheld or card. The "two-disc PS1 shows as one entry", "disc switching works" and "hidden discs still load from the playlist" checks are open.
- Dreamcast disc switching is not tested.
- Already-made playlists are not re-checked for hiding. A second run only hides when it makes a new playlist.
- The window was not looked at in the running app (the screenshot script was not run).

## If this breaks, look at
- `hidePlan` and `hideInList` in `src/core/disc-playlists.ts`: wrong entries hidden, or notes that say the wrong thing.
- `hideEntries` in `src/main/tools/disc-playlists.ts`: the gamelist edits. Check that they are in the same `applyEdits` call as the playlists.
- `setGameTags` in `src/core/gamelist-edit.ts`: it returns null when the read-back fails, and that disc is then reported as not hidden.
