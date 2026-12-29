# 365: Fill a card from one copy file (partial)

**Status: part of the issue is built. The guided page and the fill from a copy file are not.**

## What it does now
- **Reads an exFAT partition without unpacking it** (`src/core/exfat-read.ts`): lists folders, sizes and times,
  streams files (contiguous and chained), reads whole-card images through the MBR. Damage is typed and named by path;
  the rest stays readable. FAT16/FAT32 get "not supported".
- **Same source for a folder and a copy file** (`src/core/fill-source.ts`): same listing, same bytes. An image is
  identified by its first sector, never by its name.
- **List of known good and damaged files** (`src/core/file-list.ts`): JSON lines, strict reader.
- **Spotlight marker** (`src/core/never-index.ts`): on macOS, the fill tool writes `.metadata_never_index` right
  after the card is mounted, before any copy. Counted as a leftover in fill, copy and format look.
- **Eject on a Mac**: if the card is in use, waits 5 s, tries once more, never forces. `MAC_IN_USE_HINT` says what helps.
- **Speed results** (`src/core/speed-results.ts`): strict store and plain-words comparison (under 20% = "about as fast").

## Decisions
- exFAT reading reuses `exfat-check.ts` (exported, no behaviour change; two fields added to the file record:
  the raw DOS time).
- `list()` checks each file's space too; `walk()` also checks cross-links (first item keeps the space).
- The test image builder now writes names as UTF-16 units. It used to drop the low half of emoji.
- Pushed after each step, as asked. No pull request.

## Not done
- **planFill, runFill, checkFilled, the cut-off check and copyJobs still read the folder directly.** The source
  interface exists but nothing uses it yet. The "same plan from folder and image" test is therefore at listing level only.
- The copy-file creation (whole old card into one file, checked by read-back) is not built.
- The guided page, its window code and the .img choice in the tool are not built.
- Known-list is not written during a copy yet (builder exists).
- card-sweep does not remove `.metadata_never_index` (it would need its own empty-file rule).
- No mount test: this container can't mount exFAT. Cross-check is with `mkfs.exfat` and `fsck.exfat`, empty volumes only.
- No 512 GB test: the largest test volume is small. The 512 GB limit is in the code, not tested.
- Read speed is measured in memory only (about 250 MB/s; 20,000 files walked in 115 ms). No card number.

## Tests
- `test/exfat-read.test.ts` (30), `test/fill-source.test.ts` (6), `test/file-list.test.ts` (9),
  `test/speed-results.test.ts` (10), `test/never-index.test.ts` (8). Existing exFAT, eject, fill and bring-over suites pass.
- Each main check was broken once (loop check, list-line check, retry, damaged listing), and a test failed each time.

## If this breaks, look at…
- Reading a card: `src/core/exfat-read.ts` (`spaceProblem`, `walk`, `stream`).
- Folder vs copy file: `src/core/fill-source.ts`.
- The eject retry: `ejectMac` in `src/core/eject.ts`.
