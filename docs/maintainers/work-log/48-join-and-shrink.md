# 48: Join and shrink multi-disc games (CHD)

## What it does
The tool "Join and shrink multi-disc games" converts each PS1-style disc (a `.cue` with its `.bin` files, or one raw image) to a `.chd`, then updates the menu and playlist. Per game the person picks join, shrink, or both. Old discs are set aside, never deleted.

## Files
- `src/core/chd.ts` (CHD v5 cdzl writer and reader), `cd-cue.ts` (cue reader, planner), `disc-shrink.ts` (scan, checks, convert, verify).
- `src/core/gamelist-edit.ts` (`repointPaths`), `src/main/tools/disc-playlists.ts` (actions, three entries per game).
- `src/renderer/src/tools/disc-playlists/tool.tsx` and `tool.css`. Tests: `test/chd.test.ts`, `test/disc-shrink.test.ts`.

## Decisions and why
- Own writer. Facts from MAME (`chd.cpp`, `cdrom.cpp`, `chdcodec.cpp`, `chdman.cpp`) and libchdr (`chd.c`, `cdrom.c`, `huff.c`), both BSD-3. Code written, not copied.
- chdman showed what the sources left open: raw deflate, audio stored byte-swapped, self/parent fields 0 bits.
- Three History entries per game, not one: add the copies; menu and playlist; set the old discs aside. The rename engine cannot set aside, and one record would need a new path through the engine. A failure undoes the earlier ones; a cancel does the same.
- A PREGAP line is refused on any track that has another track after it in its file (chdman can't read that layout).
- Refused with a sentence: Dreamcast `.gdi`, 2048-byte ISO, other track types, data before a file's first track, an ISO header bigger than the file.
- The saving is measured on 48 evenly spaced hunks, shown as "about". Under 5% says "no real saving".
- Stems stay the same, so saves and pictures keep matching. Discs already `.chd` are not offered again.

## Done when
| Line | Status | Test |
|---|---|---|
| Test PS1 cue/bin becomes a smaller chd that runs | Smaller: met. Runs: needs a real handheld (#305) | `writes a .chd that reads back`; chdman verify, extract, info |
| Dreamcast .gdi converts and runs | Not met: refused with a sentence | `offers a single raw image ... gdi` |
| Missing track stops that game, others continue | Met | `plans a missing file as a refusal`; `refuses a disc ... whole number of raw CD sectors` |
| Failed or cancelled leaves originals, no partial | Met for damage and cancel before start. Cancel mid-run not tested | `a copy damaged after it is written ...`; `a cancel before the start` |
| Originals never removed before verification | Met. Broken on purpose: test failed, then restored | `a copy damaged after it is written ...` |

## Not done or not tested
- Not on a real handheld (#305): shrunk game starts, switches disc, keeps its save.
- Not tested: card pulled mid-conversion, full disk on either side, cancel mid-run, 10,000 games, Windows.
- "Do it for me" / "Let me decide" is a switch inside this screen. The app-wide answer (#348) is not in the base, so it is not used yet.
- Speed here (4 cores, shared): 700 MB disc written in 70 s, verified in 62 s. Output 326 MB from random-ish data.
- chdman tests run only where chdman is installed (`apt install mame-tools`); they are skipped, and shown as skipped, otherwise.

## If this breaks, look at
- `chd.ts`: `encodeHunk`, `buildMap` (order: tree, types, then lengths and CRCs), `eccFill` (parity offsets start at byte 12).
- `cd-cue.ts`: `planCue` track ranges and the PREGAP rule.
- `disc-shrink.ts`: `convertDisc` (check before keeping the copy).
- `main/tools/disc-playlists.ts`: `shrinkOneGame` and `refuseAfter` (order of entries, undo).
