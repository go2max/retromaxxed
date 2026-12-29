# 349: Fill this card from a folder (engine part)

## What it does
Copies console folders from a folder on this computer onto a card's games partition. The engine is built and tested.
The page, its three entries, the write-gate channel and undo are NOT built.

- `planFill`: reads only. Finds the console folders (or the one folder inside that holds them, such as "roms").
  Refuses a source inside the target or the reverse. Lists sections, counts saves, BIOS, artwork, themes, ports.
  Lists leftovers (._ files, .DS_Store, System Volume Information, Trash, links) with the reason. Says what is already
  on the card, and whether the files fit, with the shortfall. Tools is left out.
- `runFill`: copies the ticked sections through the shared copy loop. Saves first, then sections smallest first.
  Each finished file is recorded in `.rk3326-studio/fill-state.jsonl` (size and SHA-256).
- `checkFilled`: reads every recorded file again and compares SHA-256. "unreadable" is never "fine".
- `forgetRows`: drops records of differing or missing files, so the next run copies them again.

## Files
- `src/core/fill-card.ts` (new). `test/fill-card.test.ts` (new, 17 tests).
- `src/core/bring-over.ts`: copy loop moved unchanged into exported `copyJobs`; `bringOver` calls it.

## Decisions
- Reuse, not a second copier: same temporary name, sync, read-back, rename as "Move to a new system".
- Resume: a recorded file of the same size is skipped without being read.

## Tested
- Made-up tree: 3,000 small files, accented and emoji names, leftovers, BIOS, themes, ports, tools.
- Source finding, refusals, order, different file kept, one changed byte found, missing file reported.
- Break check: forcing the read-back to "fine" made the changed-byte test fail.
- Speed here, per-file sync kept: 5,000 files of 64 KB in 18.9 s (265 files/s); 2 GB in 21.1 s (97 MB/s).
  The 2 GB source was written just before, so the read may come from cache.
- `tsc --noEmit` and `npm run build` pass.

## Not done
- Page, its three entries, "Do it for me" / "Let me decide", 1080 and 640 screens.
- Main tool and write-gate channel. test/card-writers.test.ts already fails on the base
  (move:copy-consoles, move:copy-choice are not in its lists).
- History and undo for the fill, cut-off disc check, full-card test, mid-copy stop test (timing-dependent).

## If this breaks, look at
- `src/core/fill-card.ts`: `planFill` (source finding, leftovers), `runFill` (resume), `checkFilled` (read-back).
- `src/core/bring-over.ts`: `copyJobs`, shared with "Move to a new system".
