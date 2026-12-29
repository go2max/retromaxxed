# 365: Fill a card from one copy file

**Status: the fill from a copy works end to end (tested, and run in the app). Making the copy file and the guided page are not built.**

## What it does now
- **Reads an exFAT partition without unpacking it** (`src/core/exfat-read.ts`): folders, sizes, times, streams and
  random reads, whole-card images through the MBR. Damage is typed and named by path. FAT16/FAT32: "not supported".
- **One source for a folder and a copy** (`src/core/fill-source.ts`). `planFromWalk` is shared by `planFill` (folder)
  and `planFillFromCopy`. The copy loop reads a job from its source when it has one. The cut-off check uses the
  source's random reads. Same tree, same plan, byte-identical cards (test: `test/fill-from-copy.test.ts`).
- **A copy is used only with its record** (`<copy>.json`, format `rk3326-card-copy`, same byte count). Otherwise
  refused with the reason. A whole-card image uses its one games partition.
- **Known list while copying** (`src/core/file-list.ts`): `<copy>.list.jsonl`, written from what was placed and read back.
- **Spotlight marker** (`src/core/never-index.ts`): written on macOS after mount; never a game, copied or counted.
- **Eject on a Mac**: waits 5 s, tries once more, never forces. `MAC_IN_USE_HINT` says what helps.
- **Speed results** (`src/core/speed-results.ts`): strict store and plain-words comparison.
- **Tool and page**: `pick` takes `folder` or `copy`; the page has "From a copy of my old card".

## Decisions
- A damaged game is left out and listed. A damaged save is listed on its own line, "NOT copied".
- The known list has no timestamps, so two runs give the same list.
- The run's history file has a random name, so tests compare its records, not its bytes.
- The fixture `test/fixtures/exfat-mounted.img.gz` was made with a real mount (exfat-fuse, installed here), fsck-clean.
- The app run stubs the native open dialog (main process, screenshot run only). Product code is unchanged.

## Not done
- Making the copy file (whole old card, read back). The other agent's builder does that.
- Guided page and its "Set up my new cards" flow. Only the second button exists.
- A cut in the middle of a file is tested by truncating the copy before the run, not by a fault in the middle of a read.
- Ports in a copy get "can't tell" (there is no folder to scan for port scripts).
- card-sweep does not remove the marker (by design).
- Fill speed from a copy was not measured on a real card.

## Tests
- `fill-from-copy` (9), `fill-source` (6), `exfat-read` (30), `exfat-mounted` (4), `file-list` (9),
  `speed-results` (10), `never-index` (8). Folder fill, copy, cut-off and tool suites all pass.

## If this breaks, look at…
- The plan: `planFromWalk`, `walkCardCopy`, `planFillFromCopy` in `src/core/fill-card.ts`.
- The copy read: `streamHandle` and `openSource` in `src/core/bring-over.ts`.
- The copy file: `src/core/fill-source.ts` (`checkCopyRecord`, `openGamesPartition`).
