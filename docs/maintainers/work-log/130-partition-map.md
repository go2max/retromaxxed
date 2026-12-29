# 130: Map of the card

**What it does.** Tools tab, "Map of the card". Draws the card's parts in order, to scale, with name, size, format, what each is for, and the space no part covers. A table under the bar gives the same facts. It only looks.

**Two sources, and the screen says which:**
- A card in the reader: the computer's list of parts. No raw disk read, no password. No start offsets, so gaps can't be seen; uncovered space is one block, "Not in any listed part".
- A card copy (.img): partition table read by `src/core/partition-table.ts`. Starts and gaps are exact.

**Files.** `src/core/partition-map.ts` (rules, `mapOfImage`); `src/main/tools/partition-map.ts` (two actions, no paths from the window); `src/renderer/src/tools/partition-map/` (screen, CSS with look variables only); `data/help/jobs-partition-map.json` (own file, shared help lists untouched); `test/partition-map.test.ts`, `test/partition-map-looks.test.ts`.

**Decisions.**
- Roles come only from the label BOOT or EASYROMS, or a Linux format. An unnamed exFAT part is "Unknown", not games.
- Damaged, overlapping, all-zero or unreadable: "couldn't read it", never "empty".
- Tiny parts drawn at least 6 px wide; the table has exact sizes.
- Unused space at the end: dArkOS's first-start script uses it. Source: `data/first-start.json`, https://github.com/christianhaitian/dArkOS/blob/master/scripts/expandtoexfat.sh.rk3326

**Not done or not tested.** Choosing a .img in the real window (no file dialog in tests; the core uses real files). No screen reader run. Nothing is written, so undo and "10,000 games" don't apply.

**If this breaks, look at** `mapOfTable` and `mapOfSystemList` in `src/core/partition-map.ts`, and `roleOf` for a wrong role.

---

## Pull request text (not opened: branch pushed for review)

**What.** Map of the card: read-only picture of the card's parts, to scale, with gaps and a table.

**Tested.** `test/partition-map.test.ts` (21), `test/partition-map-looks.test.ts` (five looks, contrast, rendered table). Existing partition, drives, help-coverage, theme-contrast, keyboard-access, css-braces and looks tests pass. `tsc` and `npm run build` pass. Pictures: light 1080 px and dark 640 px.

**Not tested.** A real card, a real .img through the dialog, a screen reader.

| Done when | Status | Test |
|---|---|---|
| Parts to scale, with gaps | Met for a card copy; reader shows no offsets (allowed) | "draws the parts in order…" |
| Damaged says "couldn't read it" | Met | "reports a damaged table…" |
| Looking never writes | Met | "leaves the file byte-for-byte the same" |
| Unused end space + dArkOS note | Met | "names the unused space at the end…" |
| 640 px and screen reader | 640 px met; screen reader not run | "hides the drawing from screen readers…" |
