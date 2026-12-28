# Patch a game on the card (#148)

**What it does.** The Apply a patch tool now works on the card. Pick a game from the card's list (with search), then a patch file from this computer. The patched copy is saved as a new file next to the game, called "<game name> (patched)" unless you type another name. The original game is never changed. History gets one Undo that removes only that copy.

**Files.**
- `src/core/patches.ts`: checks the game and patch, builds the copy in memory, checks the name, the free space and that nothing has changed. Hands the file to `applyStreamedFiles`.
- `src/core/patch.ts`: the IPS warning now starts "This kind of patch can't be checked".
- `src/main/tools/patches.ts`: three actions, `load`, `choose`, `save`. The window sends a game id and a name only.
- `src/renderer/src/tools/patches/tool.tsx` and `tool.css`: the screen.
- `src/core/ledger.ts`: new `patch` action for the repair ledger.
- `test/patches.test.ts`: replaces the old save-to-computer tests.

**Decisions.**
- The copy is written through `applyStreamedFiles` in `changes.ts`, so undo is the existing one.
- Names use `stemRefusal` from `rename-plan.ts`. If the person types the game's extension, it is taken off, so the copy never ends in ".gba.gba".
- Existing names are checked by listing the folder and ignoring case, because FAT cards ignore case.
- The checksum of the source is checked before anything is written. The result's checksum is checked too (BPS and UPS).
- Zipped games and patches are refused by name and by their first bytes. The message says to unpack first.
- The old save-to-computer path is removed. The copy now always goes on the card.

**Not done.**
- Saves are not copied. `fileRefusal` in `changes.ts` refuses save-file names on purpose, and a copy of saves needs its own change path. Not loosened here.
- xdelta is still unsupported. It is not small enough to build and test safely in this change.
- The menu's gamelist.xml gets no entry. The screen says the menu shows the file name until its list is updated.
- Soft patching is not built.
- Not tested on a real card or handheld.

**Tests.** Made-up games and patches. Covers: a BPS patch on the matching game, with an undo that leaves the card as it was; a patch for another version; a cut-off patch; a patch claiming a 10 GB result; an IPS patch with the warning; zipped game and patch; a name that exists in any letter case; bad names; a game changed after the check; cancel; too little space; 10,000 games in the list. The cancel check is tested before the write only. Once the write has started, the cancel is handled by `applyStreamedFiles`.

**If this breaks, look at** `planCardCopy` in `src/core/patches.ts` (the checks before the write), then `save` in `src/main/tools/patches.ts` (where the outcome is turned into words).
