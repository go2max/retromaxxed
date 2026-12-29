# Card formats on a Mac

## The problem
`diskutil list -plist` gives the partition type, not the format. exFAT and NTFS share one type, so macOS calls an exFAT card "Windows_NTFS". The app compares with "exFAT" in several places (ready for games, games card, big files, the card checker), so on a Mac a good card could be called "not started yet", or refused.

It was found while reviewing the games card formatter (#29). No test had shown it: all were written with the names Windows and Linux use.

## The fix
`src/core/drives.ts`: the format of each partition comes from `diskutil info -plist` (`macFormat`). When it doesn't say, "Windows_NTFS" alone counts as "can't tell". The Mac's own disk is not asked about.

## Checked
- On a real Mac (29 December 2026): `diskutil list` says "Windows_NTFS" for the exFAT part, the app now says exFAT.
- Unit tests in `test/drives.test.ts`.
- `.github/workflows/mac-disk.yml` runs `test/mac-disk.test.ts` on a real Mac: it makes a disk image with the partitions of a handheld card and reads it with the app's own code. Only when code that reads drives changes.
- Not with a real card in a real reader: checklist #305.

## If this breaks, look at
`macFormat` and `listMac` in `src/core/drives.ts`. The Mac check prints what `diskutil list` said.
