# 48: Dreamcast `.gdi` discs, shrunk to `.chd`

## What it does
Shrinks a Dreamcast disc given as a `.gdi` sheet (one disc or a numbered set) to `.chd`, like PS1 discs. Anything else is refused, with the reason.

## Files
- `src/core/gdi.ts` (new): reads the sheet, plans tracks and the pad.
- `src/core/chd.ts`: writes and reads `CHGD` tracks (PAD); reads the self-reference hunks chdman writes.
- `src/core/disc-shrink.ts`: offers `.gdi` discs; Dreamcast header check instead of the PS1 check.
- `test/gdrom-*.test.ts`, `test/gdrom-helpers.ts`, `test/fixtures/gdrom/` (sample generator and `made-by-chdman.chd`, 13.6 KB).
- `test/disc-shrink.test.ts` (missing track, cancel); `test/chd.test.ts` (`pad: 0`).

## Facts used (MAME source, BSD-3-Clause; written from the facts, not copied)
- High-density area at frame 45000: https://github.com/mamedev/mame/blob/58c4e13490a9b4c2d8483ed43819600972efd761/src/lib/util/cdrom.h
- `CHGD` text, v5 map self references: https://github.com/mamedev/mame/blob/master/src/lib/util/chd.cpp
- Sheet and padding: https://raw.githubusercontent.com/mamedev/mame/mame0289/src/tools/chdman.cpp

## Decisions and why
- Track 1 is zero-padded to frame 45000; track 2 starts there; later tracks follow with no gap. A gap between later tracks could be a cut-short track, which can't be told from a gap, so it is refused.
- Sector 0 must carry `SEGA SEGAKATANA `. Refused: 2048-byte sectors, file offsets, parent CHDs, codecs other than deflate.
- chdman judges: `verify` accepts ours; `extractcd` gives back identical tracks; `info -v` matches chdman's own `createcd` (TRACK lines and SHA1s).

## Tests
- 55 tests in the five files pass here with chdman 0.264 (three skip without it). Breaks checked: the "follows directly" guard and the cancel check each fail their test.

## Not done or not tested
- Not tested: real Dreamcast discs (made-up only), the handheld (#305). No screen changed, so no visual check.
- A track 1 shorter than frame 45000 is padded, as chdman does, so a cut-off dump of that kind looks the same (a format limit). Not handled: `.cdi`, parent or LZMA CHDs.
## PR text (not opened, owner's rule)
Tested: five test files, `tsc --noEmit`, `npm run build`. Not tested: real discs, handheld (#305).
| Done-when line | Result | Test |
|---|---|---|
| Made-up `.gdi` to `.chd`, `chdman verify` accepts, unpacks the same | met | `gdrom-chdman`, `gdrom-convert` |
| Missing track in one set: reported, others finish | met | `disc-shrink`: "a set with a missing track..." |
| Cancel in the middle: originals kept, no partial | met | `disc-shrink`: "cancelling in the middle..." |

## If this breaks, look at…
- Layout: `planGdi` in `src/core/gdi.ts`. Written tracks and pad: `writeChd`, `gdromTrackMetadata`, `frameStream`.
- Read-back: `verifyAgainstSource`, `readMap`, `readHunk`. Scan: `prepareGdi`, `planAndMeasure` in `src/core/disc-shrink.ts`.
