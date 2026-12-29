# 105: Crop a game's picture in the Artwork tab

**What it does.** In the Artwork tab, each game row with a picture on the card has a "Crop picture…" link. It opens a crop screen: pick "Whole picture", "Square, from the middle" or "Screen shape, 4 to 3" (the 640 by 480 screen), or type the left, top, width and height in pixels. The picture is shown with the box drawn on it. "Show the change" makes the cropped picture and then shows the same old/new preview and "Save change" as "Change picture…". Undo is in History.

**Files.**
- `src/core/art-crop.ts`: the box check (edges, whole pixels, no empty box) and the three presets. Only numbers.
- `src/main/index.ts`: `art:crop-picture` (reads the game's picture afresh, cuts it, keeps it as a token) and `art:crop-preset`.
- `src/preload/index.ts`: `cropArtPicture`, `cropPresetBox`.
- `src/renderer/src/ArtPictureChange.tsx`: `CropPanel`, and the crop link next to "Change picture…".
- `src/renderer/src/Artwork.tsx`: passes `canCrop` (true only for a picture that is there).
- `src/renderer/src/styles.css`: crop layout.
- `test/art-crop.test.ts`: box edges, presets, a 1 by 1 picture, damaged headers, crop-then-undo.

**Decisions.**
- Reused the save path: the crop makes a token exactly like a picture from the computer, so `art:picture-preview`, `art:picture-apply`, `applyPictureChange` and Undo are the same code. No second writer.
- A picture that is missing or unreadable is flagged on the row ("can't be cropped") and the crop is refused in the main process too. Nothing is cropped from a guess.
- The screenshot screen (#106) only offers whole or middle square. The 4 to 3 preset and the four numbers were added here, because the issue asks for a crop box.
- Crop happens only in the main process (nativeImage). The window sends a box of numbers, checked against the real size.

**Not done or not tested.**
- Save and Undo in the real app were not captured on a listed game: the sample card's listed picture (Sample game 3) is not in the Game Boy Advance section I opened, and the crop preview on an unlisted game stops with "This game isn't in its console's list, so nothing was changed" (the existing rule).
- Restart of the menu on a real handheld: not tested (#305).
- Keyboard: the radios, number fields and buttons are native controls; I did not run a keyboard-only pass in the app.
- The screenshots (light at 1080 px, dark at 640 px) were taken with xvfb on the sample card.

**Done when (for #105).**
| Line | Result | Where it is checked |
|---|---|---|
| Cropped image shows on the handheld after restarting the menu | Needs a real device | #305 |
| Missing or unreadable image is flagged, not an error | Met in the screen; not in a unit test | Row text in the app; `checkCropBox` refuses; damaged-header test |
| Preview and undo | Met (shared save path) | `crop then undo` and existing `picture-change` undo test |
| Invalid gamelist.xml is reported and left alone | Existing behaviour, not changed | `picture-change` test "reports a list with invalid XML" |

**If this breaks, look at.** `prepareCroppedPicture` in `src/main/index.ts` (what is cut), `checkCropBox` in `src/core/art-crop.ts` (edges), and `CropPanel` in `src/renderer/src/ArtPictureChange.tsx` (what is sent).
