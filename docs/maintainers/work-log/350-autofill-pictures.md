# 350: Fill in pictures and duplicates

**What it does.** In "Do it for me", the picture size (Make pictures smaller) and the part to keep (Crop picture) are filled in, each with its reason and a Change button. The copy to keep in the Duplicates list now shows why it is kept, in plain words. When nothing tells two copies apart, no copy is suggested, and Select suggested extras and the space saver leave that group alone.

**Files.** `src/core/picture-fill.ts` (new: size, crop, game by name, keep-the-fill rule), `src/core/duplicates.ts` (keep reasons, ties, `extrasOf`), `src/core/types.ts` (`keepReason`), `src/renderer/src/ArtPictureChange.tsx` (crop fill), `src/renderer/src/tools/shrink-pictures/tool.tsx` (size reason), `src/renderer/src/Games.tsx` and `useChanges.ts` (reason line, tie-safe extras), `src/core/space-saver.ts`, `src/renderer/src/styles.css` (Change button at the left), `docs/maintainers/filling-in.md` (rows). Tests: `test/picture-fill.test.ts`, `test/duplicates.test.ts`.

**Decisions.**
- The app has no screen size for a handheld, so the picture size is "not known" and the usual 480 pixels is suggested, marked as suggested. Nothing else is assumed.
- The crop suggestion is the middle in 4:3 (the 640 by 480 screen). A picture already 4:3 keeps the whole picture.
- Keep order: a save, the only whole copy (not an empty file), the region you prefer, the region order, a newer revision, a verified dump. The first step that tells the top two apart gives the reason. Two copies that match on all of these are a tie: nothing is suggested.
- A copy with a save is never suggested for putting away. Two copies with saves are a tie.

**Inventory (pictures).** Adds or changes pictures: Artwork tab and Change picture (`ArtPictureChange.tsx`); Crop picture (same file); Make pictures smaller (`tools/shrink-pictures`); Find missing pictures (`tools/find-missing-pictures`, looks up names on one fixed site only after the button is pressed); Start-up picture (`tools/start-picture`); Screenshots, Use as picture (`tools/screenshots`); Personal photos (`tools/personal-photos`); Unused pictures (`tools/unused-media`).

**Not done.**
- Only size and crop are filled in on screen. The game-by-name match (`suggestPictureGame`) is in the core and tested, not yet shown on the Find missing pictures or Screenshots screens.
- No "where to look first" text and no format suggestion on screen.
- The screen size of each handheld is not in the app, so the size is never "known" from the card yet.
- Not run on a real handheld. The app run used the sample card only, with a 4:3 picture, so the crop on a non-4:3 picture was checked by unit test, not in the app.

**Checked.** Unit tests: can tell, can't tell, damaged size (0, negative, fraction, NaN), two games with one title, no title, card or game changed, tie, save wins, empty file, extras for a tie. Mutation: breaking the one-game rule and the tie guard each fails a test. App run on the sample card (copies made in its copy folder), both "Do it for me" and "Let me decide": Duplicates light 1080 and dark 640, Artwork crop (Change, then Square kept), Make pictures smaller. Screenshots are in the scratchpad under work/350/pictures.

**If this breaks, look at.** The keep reason and the tie: `findDuplicates` in `src/core/duplicates.ts`, the `steps` list. A wrong crop suggestion: `suggestCrop` in `src/core/picture-fill.ts`. Crop fill not showing or overwriting a choice: the `autoDone` and `personChose` checks in `CropPanel` (`ArtPictureChange.tsx`). The reason line missing on Duplicates: `keepReason` in `Games.tsx`.

**Done when (this branch's part).**
- Mixed folder with one Yes: not this branch (importer, `issue-350-autofill-games`).
- Every field on these pages is in filling-in.md: partly met. Rows for Games (duplicates), ArtPictureChange and shrink-pictures are updated; other picture pages are not yet filled in.
- "Let me decide" still shows every choice: met for these pages (app run).
- Tests for can tell, can't tell, damaged, the person's choice kept, card changed: met in unit tests, except "person's choice kept" for crop, which is checked in the app run only.

**Second part (same branch).** Screenshot "Use as picture": the one clear game guess shows with its reason and a Change button in "Do it for me". Card screen size: `cardScreenSize` (src/core/card-screen.ts) reads the start-up files that boot.ini uses and takes the Picture size line; the shrink tool (action `screen`) and the crop panel (IPC `art:screen-size`) use it, with the reason "Your handheld's screen, read from this card". Unknown or damaged: "not known", 480 kept. Crop fill decided by `shouldFillCrop`, tested. Use as picture was run in the app: a made-up screenshot in the sample copy's gba folder showed the guess with its reason and Change (Do it for me), and the select (Let me decide). Not done: "where to look first" text and the format suggestion.
