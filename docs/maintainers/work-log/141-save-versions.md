# Work log: #141 Save Time Machine (Keep and keep counts)

## What it does
Builds on the Saves tab (#215). Adds three things to the computer's saves copies:
- **Keep**: a version can be marked Keep and is then never removed.
- **How many to keep**: per save, All (the default) or 5, 10, 20, 50. Lowering it shows how many versions would go and how much space, and asks first. Raising it or choosing All removes nothing.
- **Removing** older versions from the app's own vault, one file at a time, after the index is written.

Never removed: the newest version, the newest good (not empty) version, kept versions, versions added from a shared save (any `origin` field, set by #246), and any version that matches what the card holds now. A save whose copy on the card can't be read, is too big, or whose folder can't be read is skipped. Nothing is removed by a keep or a plug-in.

## Files
- `src/core/save-prune.ts`: the rules (`removalsFor`), preview (`planRetention`), apply (`applyRetention`), Keep (`setVersionKept`).
- `src/core/save-vault.ts`: `keep`, `origin` and `keepLast` fields (checked when read); `changeIndex` (one index change under the card's lock, current index only); `removeObjectFile`, `removeVersionRecord`; `keepSaves` now reports `incomplete` and a failed index write as `failed`.
- `src/core/saves-view.ts`: `keepLast` per save. `src/main/saves.ts`, `src/preload/saves-api.ts`, `src/renderer/src/useSaves.ts`, `Saves.tsx`: IPC, bridge, Keep button and count control.
- `test/save-prune.test.ts`: 12 tests.

## Decisions and why
- Removal order: index first (without the versions), then object files, then version records. A stop leaves extra files only. Each object is removed only when no version in the new index names it.
- Only a current index can be changed. A damaged index, or a copy used in its place, or a newer app's index, refuses all removal.
- The count is stored per save as `keepLast`; absent or null means All.
- Keep and count changes take only the vault lock, not the busy flag: they write the vault, never the card.
- A current index is never merged with version records (only a copy used in its place is). So a record left behind after a stop can't bring back a version removed on purpose, unless the index is later damaged.

## Not done
- The picture beside a `.state` file in the timeline: left out (it needs image bytes sent to the window; not simple).
- The full-disk test: the index write failure is handled in code but not tested (no way to fill a disk in tests).
- Real handheld check of a restored save (needs hardware). The Done-when line "a full disk or read error marks the run incomplete" is covered by code and the `incomplete` field, not by a disk-full test.
- At 640px the version list sits in the narrow right column and wraps dates onto several lines. Layout was already like this in #215.

## Tested
- `test/save-prune.test.ts`: each never-removed rule, the stop between index and files, a damaged index (nothing removed), a file another version names, 5,000 versions, an old index without the new fields, a wrong-typed field.
- Break check: removing the Keep protection made two tests fail. Restored.
- Save suites (vault, restore, review, list, kill, changes, backup, ledger): 248 tests passed. Typecheck and build pass.
- Real app on the sample card: three keeps, Keep on one version, a count of 5 (nothing to remove, so no question). Light 1080px and dark 640px, screenshots in the work folder (not committed).

## If this breaks, look at
- What counts as protected: `protectedReason` and `removalsFor` in `save-prune.ts`.
- Order of writes and removals: `applyRetention` in `save-prune.ts`, and `changeIndex` in `save-vault.ts`.
- Index read and fallback: `loadIndex` in `save-vault.ts`.
