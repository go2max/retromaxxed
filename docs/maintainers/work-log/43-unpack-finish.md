# 43: Auto-archive extractor, finished

## What it does

Unpacks zipped and 7z games that a console cannot read yet (such as a zipped PSP game). After an unpack has finished and every file has been read back and checked, the Tools screen offers to set the original archive aside. That is off unless the person presses Preview and then Set aside. Set-aside is a separate change in History, with its own Undo.

## Files

- `src/core/changes.ts`: unpack records can list the archives they read from (`guards`). Undo of the unpack is refused while any of them is not at its place.
- `src/main/tools/unpack-games.ts`: two new actions, `previewSetAside` and `setAside`. The window sends only a change id or a plan id.
- `src/renderer/src/tools/unpack-games/tool.tsx` and `tool.css`: the offer, with the preview list.
- `test/unpack-games.test.ts`: seven new tests for the set-aside path.

## Decisions and why

- Two changes in History, not one. Undo of the unpack is refused while its archive is set aside, so the person can never be left with neither copy. Undo the set-aside first, then the unpack. The screen says this.
- The set-aside reuses the existing plan and apply code, so it gets the same refusals and Undo.
- The preview refuses unless every unpacked file is still on the card at its size and the archive is unchanged. It is all or nothing.
- Arcade and Neo Geo style consoles are never offered (already true before this change, now tested through the tool).

## Not done or not tested

- Not tested on a real handheld. The "game appears under PSP" check needs a real card, so it is not confirmed.
- Not tested with a real 7z archive set aside through the screen. The tests cover zip and the shared code.
- An unpack record whose archive was deleted by hand blocks the unpack's Undo, on purpose. Put the archive back to undo it.

## If this breaks, look at

- Undo refused with "The original archive is not in its place": `heldArchives` in `src/core/changes.ts`.
- Preview says "has changed since it was unpacked": `unpackedProblem` in `src/main/tools/unpack-games.ts`.
- The offer does not appear: the `setAside` field on the unpack result, and `outcome.status === 'done'` in `tool.tsx`.
