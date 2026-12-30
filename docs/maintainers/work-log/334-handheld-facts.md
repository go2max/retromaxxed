# 334: facts for the project (read-only collector)

## What it does
The handheld app has a new screen, **Facts for the project**. It reads what the project needs (kernel USB options,
controller modes, gadget modules, U-Boot text if the kernel log has it, boot.ini, screen, sudo, SSH, memory, system)
and writes one text file, `rk3326-studio/facts-for-project.txt`, on the games card. The Handheld tab of the desktop app
shows the whole text and a Copy button. Nothing is sent. It serves #334, #296, #358 and #335.

## Files
- `handheld/screens/55-facts.sh`: collector and privacy filter (POSIX sh; bash, dash and BusyBox).
- `src/core/handheld-facts-view.ts` (checks, view, no file access) and `src/core/handheld-facts.ts` (read only, links refused).
- `src/main/handheld.ts`, `src/preload/handheld-api.ts`: `handheld:facts`, no busy flag.
- `src/renderer/src/handheld/ProjectFacts.tsx`, `project-facts.css`, `HandheldTab.tsx`: the panel.
- `data/help/handheld-facts.json`; rows in `docs/maintainers/filling-in.md`.
- Tests: `test/handheld-facts.test.ts`, `test/handheld-facts-view.test.ts`, plus lists in `handheld.test.ts`, `card-writers.test.ts`.

## Decisions and why
- Values come from a fixed list of files and option names. Each is cut to plain letters, digits and a few marks.
- A filter drops lines that look private: MAC or IP addresses, long hex (serials), two-colon times, non-plain text,
  lines over 200 characters, and words such as serial, passw, wifi, hostname, address, /home, cmdline, user.
  Kernel option lines are exempt (fixed names). The count of lines left out is printed.
- "Couldn't read" is kept apart from "not found". Each read has a 2-second limit; after 15 seconds the rest says "not checked".
- The only root-related call is `sudo -n true`.

## Not done or not tested
- Not run on a real handheld; the owner runs the screen. The device checklist stays on #305. Rotation: only a device-tree value is read.
- `scripts/handheld-real-debian` not run. The app version is not bumped (installed copies need an Update).

## Pull request text (not opened)
Tested: 30 shell tests under three shells with made-up folders full of private values; the IP rule broken once
fails 3 tests; desktop reader tests; house tests; tsc; build; pictures at light 1080 and dark 640.
| Done when (#334) | Status |
|---|---|
| Finding written down per system | Needs a real handheld |
| Internet through a Mac and a Windows PC | Needs the device |
| Cable pulled or next start leaves all as before | Needs the device |

## If this breaks, look at
`facts_filter` and `facts_collect` in `handheld/screens/55-facts.sh`, and `factsView` in `src/core/handheld-facts-view.ts`.
