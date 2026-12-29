# 55. Make pictures smaller

**What it does.** A new tool, "Make pictures smaller" (Tools, Pictures and sound). It looks at the pictures the game lists on the card point to. Pictures with a longest side over 320 or 480 pixels (the choice; 480 by default) are made smaller. The file name and type stay the same, so gamelist.xml is never changed. A preview comes first: how many, about what it saves, how much free space it needs, and every picture left alone with its reason. Pressing the button writes all of them as one change. One Undo in History puts every original back.

**Files.**
- `src/core/picture-shrink.ts`: the planner (reads), the copy rule (`copyFor`), prepare (reads and copies) and write.
- `src/core/changes.ts`: `applyPictureResize` (narrow: existing PNG/JPEG only, never a gamelist, at most 500 files), a `resize` flag in `runEdits`, and `validateEdits` accepts a resized picture so Undo can read its record back.
- `src/main/tools/shrink-pictures.ts`: the window's actions. The codec is nativeImage plus the rotation mark (`orientPixels`), the same as the picture change.
- `src/renderer/src/tools/shrink-pictures/tool.tsx` and `tool.css`: the screen.
- `test/picture-shrink.test.ts`: 23 tests.

**Decisions and why.**
- One resizer: `fitWithin` (picture-change), `readPictureHeader`/`orientPixels` (personal-photos), nativeImage. PR #204 had a second resizer (`art-shrink.ts`); it was not brought in.
- "Too tall" uses the same number as width: the longest side is at most the chosen size. 480 is the default. Not checked on a real handheld.
- A smaller copy that takes MORE bytes is left alone and listed. Flat PNGs can grow when re-encoded (one sample went from 5.8 KB to 8.5 KB), so each copy is made before it is counted. The saving shown is exact.
- At most 500 pictures per change (MAX_RESIZE_BATCH). More need another run; the preview says how many are left.
- Free space: needs 2 × old + new + 16 MB. Checked before the write.
- Originals are kept as copies in `.rk3326-studio/archive` (and the first in `originals/`), as every change does. They stay on the card after Undo.

**Not done.**
- New artwork (the picture change) still uses its 1024 px limit. The 320/480 choice for new art is not wired in.
- Not checked on a real handheld: how the 480 choice looks, or scrolling before and after. Listed for #305.
- The Stop button works while looking. While writing, the change can't be stopped part way.

**Tested.** `test/picture-shrink.test.ts` (23 pass). With the related suites (changes, change-recovery, picture-change, find-missing-pictures, personal-photos, theme-sounds, free-space): 220 pass. tsc and build pass.
Real app, sample card copy, Xvfb: a textured transparent 1200×600 PNG went 710,676 → 92,637 bytes at 480×240 (transparent half kept). A 200×300 PNG and a truncated PNG were left alone. A sideways 1000×600 JPEG (EXIF 6) came out upright, 288×480. Undo gave back the 710,676 bytes exactly. Screens: light 1080, dark 640, light 640, dark 1080.
Not tested: Windows, macOS, a real card, the Stop button during a write.

**Done when** (issue #55):
| Line | Result | Test |
|---|---|---|
| 1200 px → 480 px, same proportions | Met | "shows a 1200 px wide picture…", "scales a 1200 px…" (real run too) |
| 200 px unchanged | Met | "never enlarges…", "shows a 1200 px…" (real run too) |
| Damaged reported, left alone, batch goes on | Met | "lists a damaged picture…" (real run too) |
| Real handheld: all games listed, scrolling noted | Needs a real device (#305) | — |

**If this breaks, look at…** `prepareShrink` and `copyFor` (the hash check and the byte rule), `applyPictureResize` and the `resize` branch in `runEdits`, and `validateEdits` (Undo refuses a record it can't read).
