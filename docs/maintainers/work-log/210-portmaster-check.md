# Issue 210: Read-only PortMaster check

- PR: #211 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/portmaster-check.ts`, `src/main/tools/portmaster-check.ts`, `src/renderer/src/tools/portmaster-check/tool.tsx`, `tool.css`, `test/portmaster-check.test.ts`

## What it does
New tool **Check PortMaster** (group "Check and repair"). Read-only. It reports:
- every PortMaster copy in `tools/` and `ports/`, with its version (or "version unknown");
- which copy the menu most likely runs, and why (a best guess, since the Linux partition is not read);
- whether the launcher seems to need a network, with the file and line the answer came from;
- port zips and `.squashfs` files in autoinstall folders that the menu most likely does not read.

## Decisions and why
- A stub launcher is judged together with `utils/pm_launch.txt`. If that helper is missing the answer is "couldn't tell", and PortMaster is reported as looking incomplete.
- A loose `tools/PortMaster.sh` is the launcher when the folder has none.
- "Most likely" wording, because the Linux partition is not read.

## Not done or not tested
- Upgrade, repair, moving zips, deleting `._` files, backups, undo, eject cleanup, free-space and runtime hash checks are all out (the issue has them as later work).
- 49 tests pass, 2 skipped. The skipped two need a normal user (root can read mode-000 folders), and were not run as a normal user.

## If this breaks, look at…
- Wrong copy reported: `src/core/portmaster-check.ts`.
- Test: `test/portmaster-check.test.ts`. Skipped tests are the unreadable-folder cases.
