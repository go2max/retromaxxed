# 50: Hidden Mac dotfile cleaner

**What it does.** On the games partition, it finds the hidden files macOS leaves when it copies to a card. A `._name` file counts only if it is a plain file, is smaller than 1 MB, and starts with the Mac marker `00 05 16 07`. A `.DS_Store` counts only with Finder's marker (`00 00 00 01 Bud1`) and that exact name. Those files are set aside in one change, with one Undo in History. Nothing is deleted.

**Files.**
- `src/core/mac-leftovers.ts`: the look, the per-file checks, and the re-check at move time.
- `src/core/changes.ts`: `MAX_STEPS` is now exported. `runApply` skips a plain file that is already gone before its turn (set-aside changes only).
- `src/main/tools/mac-leftovers.ts`: preview in groups of `MAX_STEPS`, re-check at move, one history note.
- `src/renderer/src/tools/mac-leftovers/tool.tsx`: the screen, with the "clean last, then eject" note.
- `test/mac-leftovers.test.ts`, `test/mac-leftovers-tool.test.ts`.

**Decisions.**
- Links, folders, and non-plain files with these names are listed under "Left alone", with the reason. Before, links were skipped silently.
- Names are matched exactly. `.ds_store` in lower case is not checked.
- A `._` file of 1 MB or more is left alone, even with the marker.
- Only the first group (2,000 files) goes into one change. The screen says how many are left, and the user looks again after.
- A file that changed after the preview, or is gone, is dropped and counted. It is not an error.
- The skip for a file already gone applies to plain-file changes only, not game moves.

**Not done or not tested.**
- Not tried on a real Mac. macOS on exFAT may list `._x` as the twin of `x`. Moving `x` may take `._x` with it. That was not tried here.
- Read-only card: the test runs only when not root. Root ignores folder permissions, so it is skipped here.
- Card taken out halfway: not tested with a real card. The existing failure path (`card-removed`) was not changed.
- Two games partitions: tested with a second folder labelled EEROMS, not a real card.
- No handheld check. The screens were checked in the real app with the sample card, light at 1080px and dark at 640px.

**If this breaks, look at.**
- `judgeFile` in `src/core/mac-leftovers.ts`: the marker, size and name rules.
- `preflight` and the loop in `runApply` (`src/core/changes.ts`): the gone-file skip.
- `move` in `src/main/tools/mac-leftovers.ts`: the re-check and the filtered plan.
