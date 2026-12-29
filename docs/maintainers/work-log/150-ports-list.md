# Issue 150: Ports

## What it does
New tool **Ports** (group "Check and repair"). Lists the ports on the card: name, size, file count, state ("Ready to run", "Needs your own game files", or "Unknown"), what is missing, and the port's own instructions as plain text. Each port can be backed up to this computer, or set aside. Updates stay with PortMaster on the handheld; the window says so.

## Files
- `src/core/ports.ts`: listing and matching (script to folder, port.json, sizes, problems).
- `src/core/ports-actions.ts`: set-aside plan, backup with read-back check, instructions text.
- `src/main/tools/ports.ts`: the actions. `src/renderer/src/tools/ports/tool.tsx`, `tool.css`.
- Tests: `test/ports.test.ts` (14), `test/ports-actions.test.ts` (11).

## Decisions
- Set aside uses the existing `planFiles` and `applyPlan` (moves, exact undo in History). Not the bulk change: bulk only adds files. Merged `origin/issue-34-theme-install` first, as asked.
- Refused, never split: unknown ports, unreadable port.json, links inside, and any port with save files (saves never move). A shared folder moves only its script.
- Backup copies the script and every file in the folder, saves included. Each copy is read back and compared by size and SHA-256. A mismatch removes what this backup wrote. Never overwrites.
- Backup does not hold the busy flag (it only writes to the computer).

## Not done or not tested
- Empty port folders stay on the card after a set-aside (moves don't remove folders). Test asserts this.
- Only one games partition is supported. Two partitions are refused with a message.
- The screen was checked in the real app with made-up ports (list only). The set-aside preview, apply and Undo were covered by tests, not by a screenshot.
- Not run on a real handheld. "Ready to run" uses the port.json `rtr` field only.

## If this breaks, look at…
- Wrong port matched or missing: `listPorts` in `src/core/ports.ts`.
- A port is set aside that should stay: `targetFor` in `src/core/ports-actions.ts`.
- Backup says a copy didn't match: `backupPort` read-back step.
- Window shows a stale list: `signatureOf` and `rowFor` in `src/main/tools/ports.ts`.
