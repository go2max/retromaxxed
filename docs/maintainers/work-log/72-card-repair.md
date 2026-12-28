# Issue 72: Repair steps after a check (no repair from the app)

- Files: `src/core/card-repair.ts` (new), `src/core/backup.ts` (exports `collect`, `readBackupIdentity`), `src/core/card-errors.ts` (error text), `src/core/help-bundle.ts` (one optional entry), `src/main/tools/card-errors.ts`, `src/main/tools/help-bundle.ts`, `src/renderer/src/tools/card-errors/tool.tsx`, `tool.css`, `test/card-repair.test.ts` (new), `test/card-errors-tool.test.ts`

## What it does
After "Check for errors" finds errors, four steps appear in order:
1. **Back up this card.** Makes a backup, then runs the #19 check on it.
2. **Repair with your computer's own tool.** Locked until a good backup of this card, made after the errors were found, exists. Then the exact steps, naming the partition by label and size.
3. **Check again.** The same read-only check.
4. **Compare with your backup.** Lists files missing, changed or new since the backup. Reads only.

Nothing in the app repairs the card.

## Decisions and why
- **Which backup counts.** A backup must (a) carry this card's sizes in its manifest, (b) be complete, (c) be made after the errors were found by the manifest's own time, and (d) pass `checkBackup`. The backup folder is shared by all cards, so the sizes are the only identity used (never drive id, reader name or label).
- **Record.** `.card-repair.json` in the backup folder holds, per card, when errors were last found and the last check's output (scrubbed). An unreadable record closes the gate. It has no `.zip` ending, so the backup list ignores it.
- **Check that can't be saved** reports "could not check", not the errors it found, because the gate could otherwise open on an old time.
- **Compare** walks the same files a backup holds (`collect`). A place that isn't mounted refuses the comparison. A missing card refuses it too. Unreadable places are reported as unreadable, never as missing. Games are not in backups, so they are not compared.
- **Mac.** The check itself is left out on macOS, so the Disk Utility steps are written and tested but never shown.
- **Busy flag.** The check still holds the busy flag during its read (unchanged from #203), so no write can overlap it. Compare does not hold it.
- **Help bundle (#77).** The last check's output goes into the bundle as one entry, cleaned like the logs.

## Not done or not tested
- Not run on a real card, or with a real `fsck` or `chkdsk`. Tests use a sample card folder, real backups and fake checker output.
- No screenshots: the sample card is FAT32/exFAT-named, which Linux does not list, so the error screens cannot be reached in the running app here.
- The unreadable-file case is not tested (root can read everything here).
- Repair steps for Windows and Linux are text only; not followed on a real machine.

## If this breaks, look at…
- A backup opening too early: `repairGate` in `src/core/card-repair.ts`. The tests "is closed by a backup made before the errors" and "closes again when errors come back" catch it.
- Wrong "missing"/"changed": `compareWithBackup`. Test "tells missing, changed and new files apart".
- A card that stops being recognised after a restart: `fingerprintOf` in `src/core/save-vault.ts` (sizes).
