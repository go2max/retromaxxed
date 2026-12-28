# 57 Bulk metadata editor (edit details)

**What it does.** Lists one console's games from its gamelist.xml in a searchable, sortable table. You tick games,
choose what to change, preview it, then apply. Details: genre, players, year, stars (rating), favourite, hidden, and
tidy titles (shown title only). Every choice per detail is leave, set or clear. Apply writes through `changes.ts`, so
History can undo it.

**Files.**
- `src/core/edit-details.ts`: the work: reading the list, request checks, preview, apply.
- `src/main/tools/edit-details.ts`: joins the work to the window and records the change.
- `src/renderer/src/tools/edit-details/tool.tsx`: the screen.
- `test/edit-details.test.ts`: tests, including the new stars, favourite, hidden, three-choice and same-name cases.

**Decisions and why.**
- Stars are shown 0 to 5 and stored 0 to 1, because people read stars more easily. Out-of-range values are refused,
  not clamped.
- Favourite and hidden show yes or no. "Clear" writes `false` only where the tag is already there or the value changes.
- Game ids include the console folder, so the same file name on two consoles never shares an id.
- Leave, set and clear are separate choices. Set needs a value; clear empties it; leave sends nothing.

**Not done or not tested.**
- Not verified on a real handheld: that a title or favourite change shows on the device, and that hidden games are
  hidden. Needs a real card.
- Leaving the Tools tab with unapplied choices is not stopped. The screen only asks before switching console.
- Not using `gamelist-edit.ts` for writes: this tool has its own byte-level editor in `edit-details.ts`, which
  already keeps every other byte. Moving it over is a separate job.
- The screen was not looked at in the real app.

**If this breaks, look at.**
- `readsBackAsIntended` in `src/core/edit-details.ts`: a refused apply with "would not read back" points here.
- `fileValueFor` and `starsOf`/`ratingFileValue`: wrong stars or wrong yes/no values.
- `applyEdits` in `src/core/changes.ts`: undo or "changed since preview" problems.
