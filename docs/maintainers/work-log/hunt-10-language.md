# Your language, and Find a game counts only game files

## What it does
1. **Your language** on the Games page duplicates view: a choice beside "Your region". It starts as this computer's
   language (with the reason shown and "Change it here"), or "No preference" when the computer's language is not on
   the list. The person's pick is kept in the window's storage, as the region is. It is used by the duplicates page,
   the Space Saver, and the settings the desktop writes for the handheld (`language=` in settings.conf).
2. **Find a game** (handheld) lists only the console's game file types. Saves, save states and pictures are not
   counted, and neither are the discs a cue, gdi, ccd or m3u sheet hides. Both the desktop and the handheld read the
   same `data/save-types.json` and the same console extensions.
3. The other handheld counts were checked: favourites, "Played lately" and the duplicates page read the Find a game
   index, so they follow item 2. The index header went from 2 to 3, so an older index is rebuilt once.
   "Clear last played" read gamelists directly, so it now counts each path once and only game files.

## Files
- `src/core/duplicate-choices.ts` (new): checks the picks from the window; anything off the lists is refused.
- `src/renderer/src/duplicate-prefs.ts` (new): storage for the region and language picks.
- `src/renderer/src/useGames.ts`, `Games.tsx`, `useDuplicateCopies.ts`, `tools/space-saver/tool.tsx`, `handheld/useHandheld.ts`.
- `src/main/computer-region.ts`, `src/main/handheld.ts`, `src/main/tools/space-saver.ts`, `src/preload/handheld-api.ts`.
- `handheld/screens/60-find-game.sh` (awk rows, index header), `handheld/screens/40-clean-up.sh`.
- Tests: `test/duplicate-choices.test.ts`, `test/handheld-find.test.ts` (the desktop comparison),
  `test/handheld-played.test.ts`, `test/handheld-duplicates-screen.test.ts`.

## Decisions
- A card's own region or language line still wins over a value the desktop computes (existing rule, tested). A pick
  made on the Games page therefore reaches a card only when the card has no line yet. Open question: should the pick
  overwrite the card's line when saving from the desktop?
- Hidden discs follow the desktop's references: a sheet's FILE/gdi lines and m3u names, plus same-name discs.
- Clean-up counts gamelist entries whether or not the file is on the card, as the desktop's menu counts do.

## Not done or not tested
- The handheld lists only top-level files of a console folder; the desktop also walks subfolders. Not changed here.
- Not run on a real handheld. Pictures: light 1080 and dark 640 of the Games duplicates page (sample card).
- The region and language hints sit tightly on the toolbar at 1080; a layout pass may be wanted.

## If this breaks, look at
- The language select: `Games.tsx` (the "Your language" block) and `useGames.ts` (`setLanguage`, `languageSource`).
- Handheld counts: the END block of `FIND_ROWS_AWK` in `handheld/screens/60-find-game.sh`; run
  `test/handheld-find.test.ts -t "counts only"`.
