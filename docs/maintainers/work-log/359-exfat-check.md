# 359: Check a card's file list before writing (exFAT)

## What it does
- Reads an exFAT partition without writing (boot, FAT, bitmap, up-case table, folders).
- Says "fine", "Don't write to this card: back up first.", or "Couldn't check this card".
- A "don't write" blocks tool, apply, undo, free-space and clean-up changes.
- The new-handheld check-up starts with a "Card file list" step.

## Files
- src/core/exfat-check.ts (checker, spec sections in its header), exfat-source, exfat-store, write-gate, tool-change.
- src/main/write-gate.ts, tools.ts, index.ts; check-up.ts and its types, main check-up tool; tools/index.tsx.
- test/exfat-image.ts (builds volumes in code) and four test files.

## Decisions
- Dirty flag alone is a note; media failure, bad boot copy, bad checksums, duplicates, shared clusters block.
- Unowned used clusters are a note. A stop never gives "fine". Check-up shows no file names.
- The gate runs before the busy flag, so a long read doesn't hold it.
- fsck.exfat -n skips root, bitmap and up-case clusters. We check them.

## Tested
- 21 checker and gate tests pass. Clearing the free-marked rule made 3 fail; restored.
- fsck.exfat -n agrees: healthy, free-marked, bad checksum, shared cluster, loop, empty mkfs.
- 40,000 files: 183 ms here, fsck -n 159 s (EXFAT_BIG=1). 100,001 files: stops, "couldn't check".
- Real app (xvfb), stored "don't write": both help levels, light 1080, dark 640.

## Not done
- Repair: not in this brief. Handheld side: another agent.
- Not gated: move, format, saves restore, handheld install.
- Windows and macOS: no direct read; only a stored result counts, and nothing writes one there yet.
- 512 GB: memory by design (16 MB bitmap, 16 MB claimed map); not run on a real card.

## PR text (no PR; pushed once)
| Done when | Status | Test |
|---|---|---|
| Damaged card seen; healthy never | met | exfat-check, exfat-crosscheck |
| Handheld reason on read-only card | not here | handheld side |
| Saves after repair, or new card | not met | no repair; real device |

## If this breaks, look at
- exfat-check.ts: claimRecord, buildResult. main write-gate.ts: checkCardFiles.
