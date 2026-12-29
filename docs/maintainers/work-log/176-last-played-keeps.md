# 176: Clean up last played: keep favourites, artwork and saves

## What it does
"Clean up last played" removes only `<playcount>` and `<lastplayed>` from the games the person chooses. This change adds a test that proves the rest of the game entry is kept, and that the game's picture and save file are the same bytes afterwards.

## Files
- `test/last-played.test.ts`: one new test. A game with a favourite, a hidden flag, a picture tag, a genre, a picture file and a save file. After cleaning, only the two play tags are gone.

## Decisions
- No app code changed. The existing code already removes only those two tags.

## Checked by hand
- Making the cleaning also remove `<favorite>` makes the new test fail. Put back.

## Not done or not tested
- "After a restart, only the games the owner kept are in Last Played": needs a real handheld.
- The menu's own copy (it can overwrite changes made while it runs) is not checked here.
- The "Tools menu entry on the handheld" is not part of this change.

## If this breaks, look at
The tag list passed to the gamelist edit in `src/core/last-played.ts` (around line 67).
