# Issue 210: Add port zips to PortMaster

- PR: draft, into `c-/ecstatic-volta-v4po0r`, built on #211
- Files: `src/core/portmaster-install.ts`, `src/main/tools/portmaster-install.ts`, `src/renderer/src/tools/portmaster-install/tool.tsx`, `tool.css`, `test/portmaster-install.test.ts`

## What it does
New tool **Add port zips to PortMaster** (group "Check and repair"). The person chooses zips they already have on the computer. The app measures them (size, CRC-32, MD5, SHA-256), then shows a preview: each zip ready or refused, with the reason. Optional: a published MD5 or SHA-256 typed next to a zip; a mismatch refuses that zip. Copy goes into `tools/PortMaster/autoinstall`, as one History change. Then the `._` file next to each zip just copied is set aside, as a second History change.

## Decisions and why
- Copies only, no download, no unpacking, no PortMaster replacement. The issue's installer upgrade (#35) is not in this change.
- Refuses when `tools/PortMaster/PortMaster.sh` is missing, because the menu most likely reads autoinstall only from there.
- Mac leftovers are found with the existing `stillLeftover` check in `src/core/mac-leftovers.ts`, which needs the Mac marker and the same size. Only `._` files next to the zips just copied are touched.
- Two History entries (copy, then leftovers) instead of one. Each step has its own undo. Combining them would need a new record type in `changes.ts`.
- Apply refuses if the preview no longer matches (signature of rows, leftovers and free space).
- Free space: needs the zips plus 16 MB spare. An unmeasured space is a stop, not a pass.

## Not done or not tested
- Not done: runtime (`.squashfs`) copies, hash check of runtimes, backup of tools/PortMaster, eject sweep of `._` files across the whole card, the upgrade to 8.x.
- Not run on a real handheld: whether PortMaster installs with Wi-Fi off. Tracked on checklist #305.
- Screen: checked in the real app (sample card, empty state, light at 1080px and dark at 640px). Not checked: the list state with zips, because choosing files opens a system dialog.
- Tests: 11 in `test/portmaster-install.test.ts`, all pass. Break check: weakening the checksum compare makes one test fail.

## If this breaks, look at…
- Copy refused or wrong: `src/core/portmaster-install.ts` (`planPortCopies`). Test: `test/portmaster-install.test.ts`.
- Leftovers removed that should stay: `setAsideDotFiles` and `src/core/mac-leftovers.ts` (`stillLeftover`).
- Window shows the wrong state after copy: `src/main/tools/portmaster-install.ts` (`apply`).
