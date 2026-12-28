# Work log

One short note for each change that was merged into `c-/ecstatic-volta-v4po0r`. Read it when something breaks: each note says what the change does, which files it touches, what was decided and why, what was not tested, and where to look first.

For symptom-first help, see [`../troubleshooting.md`](../troubleshooting.md).

## Rules for this folder

- Each pull request adds its own note file. It does not edit the table below.
- The table is updated in batches by the maintainer.
- A note is under 40 lines. It says only what the pull request or the code shows.
- If a note is wrong, fix the note in a new pull request. Do not rewrite history.

## Notes

| Issue | Name | Pull request | File | Summary |
|---|---|---|---|---|
| 9 | Card speed test | #206 | [9-card-speed-test.md](9-card-speed-test.md) | Writes and reads back a temporary test file, then removes it. |
| 25 | Card writer on Windows | #191 | [25-windows-card-writer.md](25-windows-card-writer.md) | Makes the card writer and bring-over work on Windows. |
| 30 | First start checklist | #188 | [30-first-start-checklist.md](30-first-start-checklist.md) | Steps to take the first time a flashed card starts. |
| 36 | Wi-Fi adapter check | #202 | [36-wifi-adapter-check.md](36-wifi-adapter-check.md) | Looks up a USB Wi-Fi ID in a bundled, offline list. |
| 39 | Button shortcut sheet | #186 | [39-button-shortcut-sheet.md](39-button-shortcut-sheet.md) | Per-firmware button shortcuts as a print sheet or web page. |
| 43 | Unpack zipped games | #208 | [43-unpack-zipped-games.md](43-unpack-zipped-games.md) | Unpacks zips a console cannot read, when its files are accepted. |
| 44 | Remove numbers from titles | #194 | [44-remove-numbers-from-titles.md](44-remove-numbers-from-titles.md) | Removes leading numbers from shown game titles only. |
| 47 | Join multi-disc games | #192 | [47-join-multi-disc.md](47-join-multi-disc.md) | Writes one `.m3u` playlist per multi-disc game. |
| 49 | BIOS files check | #181 | [49-bios-files-check.md](49-bios-files-check.md) | Reports which BIOS files are correct, missing or misplaced. |
| 50 | Mac leftover files | #190 | [50-mac-leftover-files.md](50-mac-leftover-files.md) | Sets aside hidden macOS files; nothing is deleted. |
| 57 | Edit game details | #193 | [57-edit-game-details.md](57-edit-game-details.md) | Edits genre, players, year and titles for one console. |
| 58 | Unused pictures and videos | #185 | [58-unused-pictures-videos.md](58-unused-pictures-videos.md) | Moves unused media to a holding folder, undoable. |
| 60 | Game list export | #183 | [60-game-list-export.md](60-game-list-export.md) | Saves the game list as CSV or a searchable web page. |
| 71 | Black screen helper | #187 | [71-black-screen-helper.md](71-black-screen-helper.md) | Read-only questions and checks for a black screen. |
| 72 | Check card for errors | #203 | [72-check-card-errors.md](72-check-card-errors.md) | Runs the OS filesystem checker without repairs. |
| 73 | Start-up files check | #182 | [73-start-up-files-check.md](73-start-up-files-check.md) | Checks `boot.ini`, extlinux and `boot.scr` for broken references. |
| 75 | What's using the space | #179 | [75-storage-space.md](75-storage-space.md) | Read-only space breakdown by console and file type. |
| 87 | Downloads for Windows, macOS, Linux | #200 | [87-package-downloads.md](87-package-downloads.md) | Packages the app as downloads with a self-check. |
| 101 | Game tags | #201 | [101-game-tags.md](101-game-tags.md) | Owner labels for games, stored in one file on the card. |
| 122 | Why won't it save? | #196 | [122-why-wont-it-save.md](122-why-wont-it-save.md) | Read-only check for causes of saves that do not stick. |
| 124 | Favorites tool | #180 | [124-favorites-tool.md](124-favorites-tool.md) | Clears favorite marks, previewed and undoable. |
| 125 | Battery helper | #195 | [125-battery-helper.md](125-battery-helper.md) | Written guidance for odd battery readings, with a safety message. |
| 132 | Card capacity test | #199 | [132-card-capacity-test.md](132-card-capacity-test.md) | Fills free space and reads it back to check the real size. |
| 143 | New device check-up | #209 | [143-new-device-check-up.md](143-new-device-check-up.md) | One read-only report over a new handheld's card. |
| 144 | Buttons, screen and sound tester | #144 | [144-button-test.md](144-button-test.md) | A screen in the handheld app: buttons and sticks, colours, one tone, a small result file. |
| 93 | Cross-platform CI and draft release | #93 | [93-release-finish.md](93-release-finish.md) | Checks and builds on three systems; a tag makes one draft release with checksums. |
| 145 | Pick a smaller set of games | #207 | [145-pick-smaller-set.md](145-pick-smaller-set.md) | Chooses a size-limited set and copies it to the computer. |
| 146 | Check game files | #198 | [146-check-game-files.md](146-check-game-files.md) | Matches game files to a checksum list the person supplies. |
| 147 | Check arcade games | #197 | [147-arcade-set-checker.md](147-arcade-set-checker.md) | Explains arcade files missing or differing from a list. |
| 148 | Apply a patch | #189 | [148-apply-patch.md](148-apply-patch.md) | Applies IPS, BPS or UPS to a copy saved on the computer. |
| 151 | Game Compatibility Guide | #205 | [151-game-compatibility-guide.md](151-game-compatibility-guide.md) | Shows per-game results from a guide that ships empty. |
| 160 | Look inside hardware files | #184 | [160-hardware-file-compare.md](160-hardware-file-compare.md) | Reads device tree files and compares two, read-only. |
| 210 | Check PortMaster | #211 | [210-portmaster-check.md](210-portmaster-check.md) | Read-only report on PortMaster copies and launchers. |
| 210 | Add port zips to PortMaster | (draft, see PR) | [210-portmaster-install.md](210-portmaster-install.md) | Copies port zips into autoinstall, checks checksums, sets aside Mac `._` leftovers next to them. |
| 212 | Games on a second card | #217 | [212-games-second-card.md](212-games-second-card.md) | Lets step 7 of move-to-new-system copy games to a games-only card. |
| 213 | Handheld app with two cards | #214 | [213-handheld-two-cards.md](213-handheld-two-cards.md) | Handheld and desktop read games from a second card. |

## Note template

Copy this into a new file named `<issue>-<short-name>.md`. Use the issue number, or the pull request number if no issue is linked. Keep it under 40 lines.

```
# Issue <n>: <title>

- PR: #<number> (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `path/one.ts`, `path/two.ts`, `test/…`

## What it does
<two or three short sentences>

## Decisions and why
- <decision>: <reason>

## Not done or not tested
- <what is missing, and what was not run (platform, real handheld, real card)>

## If this breaks, look at…
- <symptom>: `<file>`. Test: `<test file>`.
```
