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
- Tools come from one source only: a whole-card copy the person chooses (`src/core/tools-from-copy.ts`). Backups hold no tools folder, and no checksums are published (see below). Offered only when the tool is missing or cut off (empty, all zeros, or a shorter start of the copy). A tool that differs is named as changed and never selected.
- A tool is "present" only when it is a file, not a link, not empty, and not all zeros in its first 64 KB. Anything that can't be read is "unreadable", never "present".
- Published checksums: none found. `data/dtb-signatures.json` has no entries. `raw.githubusercontent.com` README of christianhaitian/dArkOS read fine but lists no checksums. The release API (`api.github.com/.../releases/latest`) answered 403 from here, and `gh api` has no access to the three system repos (dArkOS, dArkOSen-R36S, arkos4clone). So route (2) is still not built.

## Copy source (added later)
- Record check: `checkCopyRecord` (finished, size) and `readCopyGaps`. The record holds the card's layout (total size, each partition's size and file system), not volume ids. So "this card" is proved by layout only, as backups do. A record with volume ids would prove more.
- Gaps: with any gap in the copy, nothing is offered from it. The file-level overlap test is not built (it would need the file's byte range inside the copy).
- Undo: `applyToolFiles` in changes.ts writes kind "tools" records; undo is the same code as start-up files.
- Tests: test/tools-from-copy.test.ts (11) with a made-up exFAT copy from test/exfat-image.ts.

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

## Same card by volume serial (added later)
- `src/core/volume-serial.ts` (pure): the copy's serial from its games partition's boot sector (exFAT offset 100, FAT32 offset 67, little endian), and the card's id normalised (Linux "XXXX-XXXX", Windows "serial:XXXXXXXX"; a macOS UUID is "can't tell").
- Different: refused, "This copy is from another card." Same: offered as before. Can't tell: rows shown, Yes stays off until the tick "This copy was made from this card." is sent with the same plan; the main process refuses a request without it (test: "a main-process request without the tick is refused").
- Result line says tools ("The tools are back.").
