# 89 Keyboard shortcuts and accessibility

## What it does
- Ctrl+1 to Ctrl+4 (Cmd on Mac) go to Overview, Games, Backup and Tools. Ctrl+F (Cmd+F) already searched games.
- A "Keyboard shortcuts" list at the top of each card (closed until opened) shows those keys and the basic keys.
- Escape leaves an open tool, wherever focus is, and puts focus back on its "Open" button.
- A tool that opens puts focus on its title, so a screen reader reads it.
- Top-level section headings are level 2 (were level 3 under the card title), so headings read in order.
- `scripts/accessibility-walk.mjs` is the automatic walk. `docs/maintainers/accessibility-checklist.md` is the manual list.

## Files
- `src/core/shortcuts.ts`: key matching per system (Cmd on Mac, Ctrl elsewhere; never Alt or Shift) and the list.
- `src/renderer/src/Report.tsx`: the key handler (skips text fields) and the list.
- `src/renderer/src/tools/index.tsx`: focus on open, focus return, Escape.
- Heading levels: `Report.tsx`, `Saves.tsx`, `SaveShare.tsx`, `Backup.tsx`, `ListParts.tsx`, `styles.css` (`.section h2, .section h3`, `.hw-other h2, .hw-other h3`).
- `test/shortcuts.test.ts`: matching per system, and the list shows the right key.

## Decisions
- Number keys, not letters: Ctrl+letter often clashes with browser and system keys. Alt and Shift are never used.
- Nothing destructive has a shortcut.
- Escape in a tool behaves like "Back to tools", so one rule covers both.

## Not done or not tested
- The walk ran on the sample card only, under Linux, with no screen reader.
- Not checked: whether Enter pressed repeatedly on confirm questions starts a flash or delete (the walk does not do that).
- Not checked: that the status and error text is announced by a screen reader; the walk looks for text outside live regions only.
- Not checked: the reading order against what is on screen; Tab order is only checked for names and focus rings.
- Contrast is #83, translation is #86, handheld hotkeys are #39.
- NVDA and VoiceOver testing still needs a person.

## If this breaks, look at
- Shortcuts do nothing: `matchSectionShortcut` in `src/core/shortcuts.ts`, and the key handler in `Report.tsx`.
- Escape does not leave a tool: the window listener in `src/renderer/src/tools/index.tsx`. A control that calls preventDefault on Escape keeps the tool open.
- Headings look different: the level 2 change above; the CSS rules named there.
