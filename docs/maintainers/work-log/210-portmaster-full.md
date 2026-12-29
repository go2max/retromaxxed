# 210 · Full offline PortMaster

## What it does
On the existing "Add port zips to PortMaster" page, a section takes the `Install.Full.PortMaster.sh` the person
downloaded. The app reads it and never runs it. It checks the file's MD5 and cksum, takes `PortMaster.zip` and
`runtimes.zip` out, and previews: card and file versions, what is set aside, what is added, free space, and the
autoinstall zips kept. Install makes two History changes: the old `tools/PortMaster/` and `tools/PortMaster.sh` are
set aside, then the new files are written. Each runtime is checked against its zip CRC-32 after writing.

## Files
- `src/core/makeself.ts`: header, MD5 and cksum, strict gzip-tar reader.
- `src/core/portmaster-full.ts`: zip listing, mapping to card paths, plan, apply and put-back.
- `src/main/tools/portmaster-install.ts`: `fullChoose`, `fullPreview`, `fullApply`.
- `src/renderer/src/tools/portmaster-install/tool.tsx` and `tool.css`: the `FullInstall` section.
- `src/core/changes.ts`: the "occupied" guard (below). `test/portmaster-full.test.ts`: 29 tests, plus one demo writer.

## Decisions
- One History entry is not possible here. The set-aside and the add are two changes. The bulk change on
  issue-34 is for `themes/` only (`themeRefusal`) and only adds files, so it can't hold PortMaster's moves without
  weakening its rules. Kept as two entries. Undo the newer one first.
- Shared-engine change: an undo of a feature set-aside is refused before anything moves when a different file is in
  one of its old places. The record carries `guard: 'occupied'`; other set-asides are unchanged. Refusal reads
  "0 files were put back. 3 couldn't be…" with the reason.
- Settings: the repo's scripts and PortMaster docs name no settings file. The preview lists old files that are not
  in the new zips ("Not in the new zips…"). They are set aside, not deleted, and undo brings them back. In the sample
  card these are `harbourmaster-old` and `libs/old.squashfs`. Check the list on a real card.
- Makeself `skip`: the header's line count is tried, then one line fewer, and the gzip signature (1f 8b) decides. There
  is no source for which counting real installers use, so both stay supported.
- Kept on the card: `tools/PortMaster/autoinstall/`. ArkOS check: `identifySystem` (EASYROMS + boot.ini).

## App run (xvfb, sample card copy, demo installer from the test fixture)
- Choose, checksums, preview, install: card at 8.7.1, new launcher, waiting zip kept.
- Older change first: refused, nothing moved, card unchanged.
- Newer change, then older: card back to its pre-install files. Only `rk3326-studio/repairs.txt` differs: the
  append-only repair ledger, never removed.
- Screenshots: `work/210/app-*.png` and `work/210/run2-*.png`, 640 dark and 1080 light.

## Not done or not verified
- Not run on a handheld (Done-when line 2 and the autoinstall run need checklist #305).
- The releases address is text, not a link. It is confirmed by the coordinator.
- No real `Install.Full.PortMaster.sh` was read; tests and the demo use files built here.

## Done when
| Line | Status | Test or check |
|---|---|---|
| v6 in tools/, v8 in ports/ reported correctly | From #211, not changed | portmaster-check tests |
| Opens with Wi-Fi off, installs from autoinstall | Needs a real handheld (#305) | none |
| No `._*` after eject | From #318, not changed | none here |
| Undo restores the backed-up folder | Met | "right one"; app run |
| Damaged runtime caught by hash | Met | "damaged runtime"; check broken once, right-install test failed |

## If this breaks, look at
`readMakeselfHeader`, `readTarGz`, `mapArchive`, `applyFullUpgrade` (set-aside, add, put-back) and the
`guard: 'occupied'` check in `runUndo` (changes.ts).
