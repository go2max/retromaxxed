# 17 · Handheld settings in the backup

## What it does
The Backup tab now has a "Handheld settings" section. It reads ArkOS's settings
archive (`backup/arkosbackup.tar.gz`, on the games card) without unpacking it, and shows:
- the date of the file on the card, and whether it is old (over 30 days, or older than the newest save on the card);
- what the archive holds, in four groups (Wi-Fi, RetroArch, menu, emulators) with counts, and the file names on request;
- steps to make one on the handheld, and steps to put it back.

A damaged or cut-off archive is named as damaged. It is not counted, and its log is left out of the backup. If it is the only thing on the card, the result says so.
An archive whose names can't be listed (a limit hit, or a ".." name) is still copied byte for byte and counted. The window says "We couldn't list what's inside".

## Files
- `src/core/settings-archive.ts`: streaming gzip and tar reader, limits, groups, the "old" rule.
- `src/core/backup.ts`: checks each archive during collection; plan and backup use the same check.
- `src/core/types.ts`: `SettingsArchive`, `SettingsGroup`; `BackupPlan.settings.archives`.
- `src/renderer/src/Backup.tsx`, `backup-settings.css`: the section and steps.
- `src/core/sample.ts`: the sample card now holds a real small archive.
- Tests: `test/settings-archive.test.ts`, `test/tar-fixtures.ts`, and two backup test files (now using real archives).

## Decisions
- Reads only headers and skips bodies. Limits: 200,000 entries, 4,096-byte names, 4 GB unpacked. Over a limit, or a ".." name, means "couldn't be listed": still copied, not listed. Only faults in the archive itself make it damaged.
- Backslashes and a leading "/" are legal on Linux, so they are listed as they are.
- Reading takes an optional stop signal and progress callback. The Backup tab does not pass them yet.
- "Made on" is the file's date on the card. It is most likely when the handheld made it, not certain.
- Groups come from file names (e.g. "retroarch" in the path). They are a best guess, and the window says so.
- Menu names: "Backup ArkOS Settings" and "Backup dArkOS Settings" are confirmed (dArkOS update script, its release notes). dArkOSRE is not confirmed. Restoring an ArkOS archive on dArkOS is not confirmed. Sources:
  - https://github.com/christianhaitian/darkos-updates/blob/main/dArkOSUpdate.sh
  - https://github.com/christianhaitian/dArkOS/releases
  - https://github.com/christianhaitian/arkos/issues/448 (Options, Advanced, Restore Settings)
- Only reads. Nothing on the card is changed, so there is no undo to test.

## Not done or not tested
- The Linux partition copy of retroarch.cfg (not in the brief).
- Stop and progress are not wired to the window yet.
- Not tested on a real handheld or real dArkOS/dArkOSRE archives. The sample archive is made, not from a device.
- The 10,000-games case does not apply. Restore is steps only; the app never writes to the handheld.

## If this breaks, look at
- Every archive shows "damaged": check `readSettingsArchive` in `src/core/settings-archive.ts` first (checksum and limits).
- Old archives not flagged: `checkSettingsArchives` in `src/core/backup.ts` (uses file mtime, `Item.modified`).
- Old tests failing with "not a settings file": they used placeholder bytes. Make real archives with `test/tar-fixtures.ts`.
