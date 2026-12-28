# 53: Box art names: the replaced-character rule

## What it does
Finds box art in the Libretro thumbnail collection. The picture name is the game's file name with the characters `&*/:`<>?\|` and the double quote replaced by `_`. The first two come from Libretro's own guide (docs.libretro.com, "Playlists and Thumbnails"); the double quote is added here because Windows does not allow it in file names.

## Files
- No code change. The rule is in `src/core/art-index.ts` (`libretroName`) and is used by `src/core/box-art-finder.ts` (`matchPicture`).
- Tests that already cover it: `test/find-missing-pictures.test.ts` ("matches a name with & and : after the replacement rule"), `test/art-index.test.ts` (`libretroName` rule).

## Decisions
- Kept the rule as it is. A break check (removing `&` from the set) makes two existing tests fail, so the test is real.

## Not done or not tested
- "A game with a standard name gets box art that shows on the handheld" needs a real card and handheld.
- No live download from the Libretro server was tested here.

## If this breaks, look at
`LIBRETRO_UNSAFE` in `src/core/art-index.ts`, then `matchPicture` in `src/core/box-art-finder.ts`.
