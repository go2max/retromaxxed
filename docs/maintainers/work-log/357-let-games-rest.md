# 357: Let games rest (part 2)

## What it does
"Let games rest" (Games group) has two parts.
- **On the card:** lists the games from each console's gamelist.xml. The person ticks games. Each is copied to a
  folder on this computer, read back and checked by SHA-256 against the card file. Only then one change sets the
  game file aside in the set-aside place (`.rk3326-studio/archive/<id>/`) and takes its exact `<game>` block out of
  gamelist.xml. Saves and pictures stay. Room is freed only by the existing Free up space step.
- **Resting on this computer:** reads the records in the rest folder strictly. Bring back checks the computer copy's
  size and SHA-256 first, checks the card has room, refuses to write over a file, and writes the game file and the
  `<game>` block as one Undo group. If the list already has an entry for that path, that entry is kept and the
  message says so.

## Files
- `src/core/resting.ts`: the block finder (exactly one `<game>` for the name), block removal and insertion, the
  record reader (strict: size limit, exact fields, the block must be one `<game>` for that file, no CDATA), and the
  suggestion rule.
- `src/main/tools/rest-games.ts`: the four actions (scan, rest, resting, back).
- `src/core/changes.ts`: `renameTargetRefusal`. A rename target may now also be inside the set-aside place
  (`.rk3326-studio/archive/`). Nothing else in the studio folder is a target. Existing rules are unchanged.
- `src/renderer/src/tools/rest-games/tool.tsx` and `tool.css`; `data/help/rest-games.json`; a row in filling-in.md.
- `test/rest-games.test.ts`, `test/save-room-pull.test.ts`.

## Decisions
- Rest and bring back use the existing engines: applyRename (rest, one change) and applyStreamedFiles plus applyEdits
  in one change group (bring back, one Undo through undoGroup).
- Records are named by a hash of the card path, never by the game's name. Only the record's own list may receive its block.
- Suggestions come only when at least 5 games have a play date, every date is after 2025-01-01 and not in the future,
  and there is no unreadable date. Nothing is ticked for the person. "Trusted clock" is judged from the play dates
  themselves, not from a handheld clock check.
- A partly finished rest keeps the computer copy, because the card's Undo needs the state it is in.
- Bring back order: file first, then the list entry. If the app stops or the card is pulled between them, the card
  has a file and no entry (never the reverse), and the next try sees the exact file and only adds the entry.
- Suggestions also need the Play tab's clock check (`handheldClockAgrees` in `src/core/play.ts`) to agree.

## Not done or not tested
- Multi-disc sets (.m3u, .cue, .gdi, .chd) are not rested: the scan skips them. Coordinator asked for sets together; not built.
- Bring back with the card pulled at each step, and the next try or Undo: tested (`test/rest-games.test.ts`). A real process kill is not tested here; the pull stands in for it.
- Emulator and EmulationStation behaviour with a game whose block was removed and restored: not on a handheld (#305).
- Screenshots: the rest page was looked at in the real app (light 1080, with the sample card). Bring-back's list was not.

## If this breaks, look at
`rest` and `back` in `src/main/tools/rest-games.ts`, then `findGameBlock`, `addBlock` and `readRecord` in
`src/core/resting.ts`, then `renameTargetRefusal` in `src/core/changes.ts`.
