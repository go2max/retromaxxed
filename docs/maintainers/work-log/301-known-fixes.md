# 301: Shared list of known fixes

## What it does
- A list in `data/game-fixes.json` names exact game files (by size and SHA-1 or CRC-32). For each: what breaks, what the app can set (an emulator and core from its own list), a public page that names the version, the date, and whether it was only reported or confirmed by N people.
- "It starts, but breaks later" panel: after "Look at this game", a file with an entry shows "There is a known fix for this exact file". Preview, then "Try it" sets the emulator for that game through the same step and Undo as the other choices. Nothing is applied by itself.
- A file whose title is in the list with another checksum gets one line: "A fix is known for another version of this game; it may not fit." Titles never match a file.
- "Give a fix back" makes a text for a GitHub issue: console, size, SHA-1, CRC-32, emulator, core, and what breaks as typed. No file name, path or title. The person copies it and sends it.
- The issue form `.github/ISSUE_TEMPLATE/game-fix.yml` takes that text.

## Files
- `src/core/game-fixes.ts`: the strict checker, the matcher, the window's words, the report text. Pure.
- `src/core/game-file-hash.ts`: SHA-1 and CRC-32 of the file, and of the file after its header (the same header rule as the checksum lists, `headerRule` in `game-verify.ts`).
- `src/main/fix-recipe-ipc.ts`: checks the list once at start; `recipe:look` adds `knownFix`.
- `src/preload/handheld-api.ts`, `src/renderer/src/handheld/RecipePanel.tsx`: the types and the block.
- `data/game-fixes.json`: empty, see below.
- `scripts/check-game-fixes.mjs`: checks a list file. `node scripts/check-game-fixes.mjs [file]`.
- Tests: `test/game-fixes.test.ts`, `test/game-fixes-file.test.ts`, `test/game-fixes-check.test.ts`.

## Decisions
- The list starts empty. Entries need a public page that names the exact version or checksum. None was found in libretro docs or core readmes on raw.githubusercontent.com, so none is invented.
- Only emulator and core can be set. No setting list and no button layout: the app has no per-game setting yet (`KNOWN_SETTINGS` is empty).
- The window gets the file's size and checksums, but only so the text to send can be made. They are not shown anywhere else.
- A list that fails its check is shown as "couldn't be read", never as "no fixes".
- The old `data/patches.json` list (#350) is unchanged and still shown as before.

## Not done or not tested
- No real entry, so the "known fix" block has never been seen with a real match. The unit tests cover matching; the panel block was checked only by the empty-list picture.
- "Keep it" is not a separate button: a tried emulator is kept, and Undo puts it back.
- Not tried on a real handheld. Pictures: `work/301-known-fixes/panel-light-1080.png` and `panel-dark-640.png` (sample card, empty list).

## If this breaks, look at
- `checkGameFixes` in `src/core/game-fixes.ts` (a list that is refused shows "couldn't be read").
- `knownFixLook` in `src/main/fix-recipe-ipc.ts` (the hashing and the match).
- `KnownFixBlock` in `RecipePanel.tsx`.
