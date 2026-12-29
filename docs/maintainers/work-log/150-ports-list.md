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
- Saves stay put. A port with saves is set aside without its save files (and game lists): the game moves, the saves stay on the card, and the preview says so. Re-adding the port picks up where it left off. Undo is exact.
- Refused, never split: unknown ports (no folder, or no script), unreadable port.json, and links inside. A shared folder moves only its script.
- After a set-aside, a folder that holds only saves (or is empty) is not a port: it shows as one line, "Saves of ports that are not on the card: N". Folders are never deleted.
- Backup copies the script and every file in the folder, saves included. Each copy is read back and compared by size and SHA-256. A mismatch removes what this backup wrote. Never overwrites.
- Backup does not hold the busy flag (it only writes to the computer).

## Not done or not tested
- Emptied port folders stay on the card (moves don't remove folders, and folders the person made are not deleted).
- Only one games partition is supported. Two partitions are refused with a message.
- Real app, sample card copy, made-up ports: list, backup, preview, set aside, and Undo (History, "Put back") driven by script. Screenshots light 1080 and dark 640 of each step: /tmp/claude-0/s/511726110536/scratchpad/work/150/flow/ (`*-light1080.png`, `*-dark640.png`). Not checked at 640 light or 1080 dark.
- Not run on a real handheld. "Ready to run" uses the port.json `rtr` field only.

## If this breaks, look at…
- Wrong port matched, or saves shown as a port: `listPorts` and `onlySavesIn` in `src/core/ports.ts`.
- Saves moved, or saves refused: `isKeptSave` in `src/core/ports.ts`.
- A port is set aside that should stay: `targetFor` in `src/core/ports-actions.ts`.
- Backup says a copy didn't match: `backupPort` read-back step.
- Window shows a stale list: `signatureOf` and `rowFor` in `src/main/tools/ports.ts`.
