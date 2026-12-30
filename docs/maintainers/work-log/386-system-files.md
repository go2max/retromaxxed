# 386: Put back damaged start-up files from known good copies

## What it does
The Start-up files page has a new part, "Damaged start-up files". **Look for damaged start-up files** compares the BOOT files (boot.ini and .dtb) with the newest checked copy of this card. Each file that is missing or different is an offer. Nothing is written until **Yes, put these back**. Undo is on the same page and in History.

## Files
- `src/core/system-repair.ts`: picks the copy (same card sizes, complete, newest first, at most 3), builds offers and notes.
- `src/main/tools/start-up-check.ts`: `repair-offers` (read only, no busy flag) and `repair-apply` (one preview id, inside the change).
- `src/renderer/src/tools/start-up-check/tool.tsx` and `tool.css`: the panel.
- `test/system-repair.test.ts`: 10 tests on fake cards.
- `data/help/jobs-a.json`: help entry `job-put-back-start-up-files`.

## Decisions and why
- Restore reuses `planBootRestore` and `applyBootRestore`: they check each file's checksum, copy the card's files first, and write one undoable change.
- Only copies with the same card sizes are offered. A copy from another card is never offered. The Backup tab is unchanged.
- No published checksums exist in the repo (`data/dtb-signatures.json` is empty), so that route is not built. A file with no checked copy is only named.
- Backups hold no tools folder, so tools are never offered. The page says whether the tools folder is there.
- A missing screen file means nothing is offered: the card can't say which board it is for.
- The Linux part is only reported.

## Not done or not tested
- Not tried on a real handheld. The page says it can't tell whether the handheld will start.
- Not built: a list of expected tool files (so a missing tool file is not named), the published-checksum route, offers when the card has no screen file.
- The screenshots show the page with no offers: the sample card has no BOOT part, so no copy can be made. No picture of an offer yet.

## Tests (test/system-repair.test.ts)
Healthy card gives none; cut-off boot.ini gives an offer, Yes, and Undo gives identical bytes; missing boot.ini gives an add; changed boot.ini gives an offer; other-card copy never offered; damaged newest copy skipped; no screen file, nothing offered; missing tools folder named; unopenable part reported; card changed after the offer is refused. Breaking the same-card filter makes "never offered from another card" fail.

## Done when (issue #386)
| Line | Status | Test |
|---|---|---|
| Only BOOT and games part; Linux only reported | Met; tools only checked for presence | "says a part of the card that cannot be opened is only reported", "names a missing tools folder..." |
| Known good: published checksum, checked copy, or two copies | Checked copy met; published route not built | "skips a damaged copy...", "offers nothing when the card has no screen file..." |
| .dtb and boot.ini only from this card's copy | Met | "never offered from a copy made from another card..." |
| Preview, one Yes, Undo byte for byte | Met in core; UI not tried with an offer | "offers to replace a cut-off boot.ini...", "refuses to put back when the card changed..." |
| Made-up card: right offer each, none when healthy | Partly: a missing tool file is not named | "gives no offer for a healthy card...", "offers to replace...", "offers to add..." |

## If this breaks, look at
`planRepair` in `src/core/system-repair.ts`: which copy is picked (`sameCardCopies`) and how the preview becomes offers. The restore is in `src/core/boot-restore.ts`.
