# Issue 36: Will this Wi-Fi adapter work?

- PR: #202 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `docs/wifi-adapters.md`, `data/wifi-adapters.json`, `src/core/wifi-adapters.ts`, `src/main/tools/wifi-adapters.ts`, `src/renderer/src/tools/wifi-adapters/tool.tsx`, `wifi-adapters.css`, `test/wifi-adapters.test.ts`

## What it does
Tool **Will this Wi-Fi adapter work?** (Handheld group). Type a USB ID such as `0bda:8179`, or part of a product or chip name. Answers from a bundled list, offline. Reads and writes nothing on the card.
Three answers:
- **Listed as supported by _system_**, with chip, driver, firmware, source, date and a link.
- **Driver not found in what we checked.** The code path exists but no entry uses it yet.
- **Unknown.** No match. Says this does not mean the adapter won't work.
Every answer also says a listed driver does not prove the adapter works.

## Decisions and why
- Data: 186 entries from driver ID tables and the dArkOS-based projects' files, each with a source.

## Not done or not tested
- Checked in the real app on Linux (sample card, 640px and normal width). Not tested on Windows or macOS.
- Tests use no symlinks and no tight timings, but have not run on those systems.

## If this breaks, look at…
- Wrong match: `src/core/wifi-adapters.ts`. Bad data: `data/wifi-adapters.json` (format check in the test). Run `test/wifi-adapters.test.ts`.
