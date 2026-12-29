# 210 · Full offline PortMaster

## What it does
On the existing "Add port zips to PortMaster" page, a new section takes the `Install.Full.PortMaster.sh` the person
downloaded. The app reads it and never runs it. It checks the file's own MD5 and cksum, takes `PortMaster.zip` and
`runtimes.zip` out, then shows a preview: card and file versions, what is set aside, what is added, free space, and
the autoinstall zips that stay. "Install" makes two History changes: first the old `tools/PortMaster/` and
`tools/PortMaster.sh` are set aside, then the new files are written. Each runtime is checked by its zip CRC-32 after writing.

## Files
- `src/core/makeself.ts`: header, MD5 and cksum, strict gzip-tar reader (files and folders only, size caps).
- `src/core/portmaster-full.ts`: zip listing, mapping to card paths, the plan, apply and put-back.
- `src/main/tools/portmaster-install.ts`: actions `fullChoose`, `fullPreview`, `fullApply`.
- `src/renderer/src/tools/portmaster-install/tool.tsx`: the `FullInstall` section.
- `test/portmaster-full.test.ts`: 26 tests, all built in the test (Makeself, tar and zip files).

## Decisions and why
- Two History entries, not one. `changes.ts` has no combined change, so set-aside and add are separate. If the add
  fails, the set-aside is put back at once. Undo the newer one first, then the older one.
- Kept on the card: `tools/PortMaster/autoinstall/`. The check code names no PortMaster settings file, so none are kept.
  Any settings file inside the old copy is set aside, and undo puts it back. Open question.
- Payload offset: the header's `skip=` line count is tried, then one line fewer. Only the gzip signature (1f 8b) decides.
- The ArkOS-family result comes from `identifySystem` (EASYROMS partition and boot.ini). Not checked on a real R36S.
- The window receives names, sizes and reasons only. Computer paths stay in the tool session.

## Not done or not tested
- Not run on a handheld. Done-when lines 2 and 3 need a real device (checklist #305).
- No screenshots: the real-app run at 640 and 1080 is not done.
- The releases address is written in the code and the screen as text only. It is not a clickable link yet.
- No real `Install.Full.PortMaster.sh` was read. Tests use files built here.
- Not checked: the offset rule on a real installer, and a bomb over the total cap (only the size-field refusal is tested).

## Done when (this branch)
| Line | Status | Test |
|---|---|---|
| v6 in tools/, v8 in ports/ reported correctly | Not changed here; from #211 | portmaster-check tests |
| Opens with Wi-Fi off and installs from autoinstall | Needs a real device (#305) | none |
| No `._*` left after eject | Not changed here; from #318 | none here |
| Undo restores the backed-up folder | Met | "right one" |
| Damaged runtime caught by hash, not left on card | Met | "damaged runtime"; check broken once and the right-install test failed |

## If this breaks, look at
`readMakeselfHeader` (payload offset), `readTarGz` (refusals), `mapArchive` (card paths),
`applyFullUpgrade` (set-aside then add, and the put-back on failure), and `planFullUpgrade` (the menu and ArkOS rule).
