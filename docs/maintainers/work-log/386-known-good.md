# 386 (part 2): Name the expected tool files, and say what is known good

## What it does
The Start-up files page's **Damaged start-up files** part (from `386-system-files.md`) now also has a **Tools folder** list. It names the tool files the app expects and says each one is present, missing, empty or all zeros (most likely cut off), or unreadable. Nothing from the tools folder is ever offered for restore. Start-up offers are unchanged.

## Files
- `src/core/expected-tools.ts`: the list (one helper, `RK3326 Studio.sh`), the per-file check, and the app-folder test.
- `src/core/system-repair.ts`: the report gets `tools`. All reading of the tools folder happens before the notes are written.
- `src/renderer/src/tools/start-up-check/tool.tsx`: the **Tools folder** block.
- `test/system-repair.test.ts`: 8 new tests in one new group; one old test updated to the new report.
- `data/help/jobs-a.json` and `docs/guide/put-backup-back.md`: two sentences each.

## Decisions and why
- The list is one file. It is the helper this app puts on the card. It is expected only when the app's own folder `rk3326-studio/` is on the games part. No system project's tools are listed: the repo does not say what they hold.
- Tools are never offered. Backups hold no tools folder, and no checksums are published (see below), so a tool has no "known good" copy.
- A tool is "present" only when it is a file, not a link, not empty, and not all zeros in its first 64 KB. Anything that can't be read is "unreadable", never "present".
- Published checksums: none found. `data/dtb-signatures.json` has no entries. `raw.githubusercontent.com` README of christianhaitian/dArkOS read fine but lists no checksums. The release API (`api.github.com/.../releases/latest`) answered 403 from here, and `gh api` has no access to the three system repos (dArkOS, dArkOSen-R36S, arkos4clone). So route (2) is still not built.

## Not done or not tested
- No published checksum route. Not tested on a real handheld, and no offer has been seen with a real BOOT part (the sample card has none).
- Only one tool is expected. Other handheld tools are not named.
- Picture: `work/386-known-good/start-up-1080-light.png` and `start-up-640-dark.png` show the Tools folder list (cut-off helper), not an offer.

## Tests (test/system-repair.test.ts, 18 tests in all)
Cut-off (empty) tool named and left alone; all-zero tool named as cut off; missing tool named, no offer; healthy tool "present"; a folder with the tool's name is "unreadable"; no app folder means no tool expected; empty boot.ini offered and Undo gives identical bytes; card pulled in the middle refused. House tests (12 files, 265 tests) pass. Breaking the zero check made 2 tests fail; the check was restored.

## Done when (issue #386)
| Line | Status | Test |
|---|---|---|
| Only start-up part and tools; Linux only reported | Met | "says a part of the card that cannot be opened is only reported" |
| Known good: published checksum, checked copy, or two copies | Checked copy met; published checksum not found; two-copy route not built | "skips a damaged copy and uses the next one" |
| `.dtb` and `boot.ini` only from this card's copy | Met | "never offers from a copy made from another card" |
| Preview, one Yes, Undo byte for byte | Met | "offers to replace a cut-off (empty) boot.ini ... Undo gives back the same bytes" |
| Made-up card gives the right offer each; healthy gives none | Met for start-up files; tools named, not offered | "gives no offer for a healthy card", "names a missing tool ..." |

## If this breaks, look at
`checkToolFile` in `src/core/expected-tools.ts` (the zero and all-zero rules), and `planRepair` in `src/core/system-repair.ts` (where the tools lines join the report).
