# #5 Clone board detector (and the rest of #4 Screen panel)

## What it does
The Overview's Handheld section now shows a **Board** line with one of four answers:
known board (named), likely clone, can't tell, or blank card. Under it, the panel, and the files or labels the
answer is based on. One line says the board and panel are what the card is set up for, which may not be the screen
fitted. "Unknown panel" replaces "Not recognised". The Hardware tab shows the speaker warning when the signs point
to a V20 clone. "Move to a new system" adds the same warning to the chosen system when that system has one.

## Files
- `data/board-signs.json`: the signs. Clone signs are DTB file names and partition labels. Genuine signs are a
  SHA-256 of a DTB with a board name. Each sign has a note and an https source.
- `src/core/board.ts`: reads the signs and gives the answer. New file, so identify.ts is untouched.
- `src/core/scan.ts`: adds `board` to the report. Also flags a mounted partition that can't be listed as a read failure.
- `src/core/types.ts`, `src/core/report-text.ts`: the new field and a Board line in the copied report.
- `data/systems.json`, `src/core/systems.ts`: `cloneWarnings` on arkos4clone (the wording from black-screen.ts).
- `src/main/move.ts`: adds `cloneWarnings` to the system's warnings when the card's board is a V20 clone.
- `src/renderer/src/Report.tsx`: Board and Panel rows, the note, the Hardware tab warning.
- Tests: `test/board.test.ts`, `test/board-scan.test.ts`.

## Decisions
- Only files in use count, as the screen check does. A spare clone file does not decide.
- A file name is never enough for a genuine answer. Only a SHA-256 can name a board.
- A mixed answer (genuine and clone, or two boards) is "can't tell".
- Blank needs every partition mounted and listable, no start-up files, and no known partition name.
- Clone signs come from the Handhelds Wiki page (opened 2026-12-28). It says some clones share the original board,
  so a single sign is shown as "likely", never as proof.
- The speaker warning fires only on a sign marked `v20: true`. The wiki does not tie any sign to V20, so none is
  marked. The warning therefore cannot show with the shipped data until a source does.

## Not done or not tested
- No genuine board records ship: no public source with a board's DTB hash was opened. A known-board answer is tested
  only with a copy of the data.
- Nothing was checked on a real board. Clone signs are from the wiki, not from hardware.
- The move warning has no unit test (it is inside the IPC handler). Checked by reading only.
- Not included: chip check (#113), clone audio and controls (#74).

## If this breaks, look at
`identifyBoard` in `src/core/board.ts`, the sign rules in `data/board-signs.json`, and the Board rows in `Report.tsx`.
