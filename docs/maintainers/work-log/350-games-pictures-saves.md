# 350: "Let me decide" shows the suggested games, pictures and saves

## What it does
- Save copy (save-convert): the suggested copy is checked in both ways, with its reason. "Let me decide" lists the choices.
- Newer save copy (Saves): the suggested copy is marked in both ways. "Let me decide" lists both copies with that one marked and its reason.
- Incomplete games (check-up): ticked in both ways, as the check found them. Programs to install again are never ticked.
- Picture crop (ArtPictureChange): the suggested part is chosen in both ways (the fill runs once the level is answered). "Let me decide" shows all parts, the same one checked, with its reason.
- Shrink pictures: the size reason line shows in both ways.
- Screenshot game (UseAsPicture): the guessed game's reason shows in the "Let me decide" list too.
- Disc playlists: each game's reason shows in the "Let me decide" list.
- The field list in docs/maintainers/filling-in.md is updated for these rows.

## Files
- src/core/picture-fill.ts (shouldFillCrop: any answered level), src/renderer/src/ArtPictureChange.tsx
- src/renderer/src/tools/save-convert/tool.tsx, src/renderer/src/Saves.tsx
- src/renderer/src/tools/check-up/CompleteGames.tsx
- src/renderer/src/tools/shrink-pictures/tool.tsx (unused hook removed)
- src/renderer/src/tools/screenshots/UseAsPicture.tsx, src/renderer/src/tools/disc-playlists/tool.tsx
- test/picture-fill.test.ts (the "Let me decide" case now expects the fill)

## Decisions
- The suggestion is the same in both ways; "Let me decide" only adds the full list and the reason. No new rule was invented.
- Game importer and SaveShare already showed their suggestion and reason in "Let me decide"; checked by reading, unchanged.

## Not done
- Saves: the "Let me decide" list for the newer copy is not screen-tested.
- Games.tsx duplicates, emulator per game, game fixes, save format changes, which save belongs to which game: not checked here.
- A test for "a folder of 2,000 mixed files is sorted with one Yes" was not run in this pass.
- No screen was looked at in the real app.

## Tested
- tsc --noEmit: passes.
- 25 test files for these tools and the field list: 391 tests pass (includes test/help-gate.test.ts, test/filling-in-fields.test.ts).

## If this breaks, look at
- shouldFillCrop in src/core/picture-fill.ts; the save copy rules in save-convert and Saves.
