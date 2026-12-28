# 108 Menu Music Manager

## What it does
A tool in "Pictures and sound" that looks after the menu background music on the games partition, in the `bgmusic` folder.
- Lists the tracks with size. Each track is checked by its type and first bytes. Bad ones are listed with the reason.
- Plays a track on the computer (Play). Shows how to turn music on in the handheld menu.
- Adds .mp3 and .ogg files, chosen in a dialog or dropped on the window. Shows a preview first. Refuses other types, empty files, fake audio, too-large files and names already on the card.
- Removes tracks by set-aside with a preview. History can put them back.
- Says when there is no bgmusic folder yet, or when it can't be read. It never shows "empty" for a folder it could not read.

## Files
- `src/core/menu-music.ts`: listing, track checks, playback bytes, add checks. Reads only.
- `src/main/tools/menu-music.ts`: the window's actions. Sends numbers and ids only. Writes via `changes.ts`.
- `src/renderer/src/tools/menu-music/tool.tsx` and `tool.css`: the screen.
- `src/core/ledger.ts`: added the `add` action and its label, so adds show in History.
- `test/menu-music.test.ts`: 17 tests.

## Decisions and why
- Adds use the existing `applyStreamedFiles` in `changes.ts`. It already refuses existing names, checks files after writing, and undoes an add. No new write function was needed.
- Removal uses `planFiles` and `applyPlan` (set aside, not delete).
- Dropped files come as bytes from the window, never as paths. Dialog files are read in the computer process.
- Each file's CRC-32 is computed before writing, as `applyStreamedFiles` requires.
- Track numbers from the window are checked against the last list. Names are never taken from the window.
- The busy flag is held only for the write, not for reading the folder.
- Track names with `\`, `/`, `:` or control characters are refused, so they can't work on Windows.

## Not done or not tested
- Not tested on a real handheld. The "plays on the handheld with Frontend Music on" check is still open.
- Header check only, not a full decode. A file that passes the check but fails to decode shows "won't play" only when Play is pressed.
- Theme music is mentioned as a note. The app does not check whether a theme has its own music.
- Ordering and volume are not here (#110, #111, #109).
- The screen was checked once in the real app at 640px (empty card). Not checked with tracks present.

## If this breaks, look at
- `checkMusicAdds` and `looksLikeMusic` in `src/core/menu-music.ts`: wrong files accepted or refused.
- `add` in `src/main/tools/menu-music.ts`: an add that doesn't show in History, or wrong card path (`bgmusic/<name>`).
- `listMusic`: a folder shown as missing or empty when it could not be read.
