# Issue 150: Ports list (partial)

- Status: partial. The list and its checks are built and tested. The screen, set-aside with Undo, and backup are NOT built.
- Files: `src/core/ports.ts`, `test/ports.test.ts`, this note.

## What it does
`listPorts(portsRoot)` reads the ports folder without following links. Each launch `.sh` in it is matched to a folder, in this order:
1. A folder whose `port.json` lists the script in `items`.
2. The folder the script names in `GAMEDIR`.
3. A folder with the script's base name.

Each row gives: a cleaned name (port.json title, else the script name), folder size in bytes and file count, status (`ready`, `needs-files`, `unknown`), and problems (`no-folder`, `no-script`, `missing-items`, `port-json-unreadable`, `shared-folder`).

## Decisions
- Size is `lstat` per file, summed. A folder that could not be fully read has `bytes: null`, never 0.
- A script with no folder and no GAMEDIR is "unknown", not "broken". Only a GAMEDIR that names a missing folder is "broken".
- A folder claimed by two scripts is flagged on both, so neither is set aside alone.
- PortMaster, autoinstall, libs, runtimes, utils and harbourmaster are never listed as ports.
- Names are cleaned: control and bidi characters and path separators become spaces, cut at 80 characters.
- Files are read in groups of 200. Scripts and port.json are read at most 64 KB.
- Damaged or oversized port.json is flagged, never treated as ready.

## Not done
- No window or tool entry. No real handheld or sample-card screenshot.
- No "remove" (set aside), no Undo, no backup. These need the bulk change from `origin/issue-34-theme-install` (38 commits ahead of this branch). That branch was not merged here.
- No update check against PortMaster (issue says to point to PortMaster on the handheld).
- The "ready to run" rule uses the `rtr` field only. Not checked against a real PortMaster card.

## Tests
`test/ports.test.ts`, 14 tests: sizes against the file system, deleted folder flagged broken, folder with no script, unknown script, port.json matching and missing items, shared folder, damaged port.json, odd names, 200 ports, PortMaster not listed, unreadable folder. Break check: disabling the GAMEDIR "broken" rule makes "flags a port whose folder was deleted as broken" fail.

## If this breaks, look at…
- Wrong folder matched: `matchFor` loop in `listPorts` in `src/core/ports.ts`.
- Sizes wrong: `measureFolder`.
- Names look odd: `cleanName`.
