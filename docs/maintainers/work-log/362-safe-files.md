# 362 Safe Files: checksum check before a copy

**Status: built and tested. Not tried with a real key or a real VirusTotal call (by rule).**

## What it does
- Asks VirusTotal, one checksum at a time, whether scanners warn about a file. Only the SHA-256 is sent, after a yes.
- Words: "Nobody reported a problem", "Not known there. That is not the same as safe.", "4 of 74 scanners warn: don't use it", "Couldn't ask (...)", "Not checked". Never "safe" or "clean".
- A warned file is not copied and says why. A program with no answer waits; a game or archive goes on and is marked.
- "Check this card" on the check-up page: programs, then archives, then games. Pauses at the free limit; Stop; Continue after a restart.

## Files
- `src/core/safe-files.ts`, `src/core/safe-check.ts`: words, copy rules, limits, list order.
- `src/main/safe-files-service.ts`: queue, limit, one request at a time, saves one at a time.
- `src/main/safe-files-gate.ts` and the importer and PortMaster tools: the gate before a copy. Check page: `src/main/tools/safe-check.ts`, `SafeCheck.tsx`.
- `docs/safe-files.md`: the VirusTotal rules and what the app does against each.

## Decisions
- Two checks at once used to both pass the minute limit. Fixed: requests run one at a time and each slot is counted before its request.
- The key lives in the system's safe storage; a plain or unknown Linux backend refuses to save it.
- "Let me decide" changes only which kinds the check page asks about. The copy always asks again.

## Tests
- `test/safe-copy-both-ways.test.ts`: a made-up bad checksum stops the copy in "Do it for me" and in "Let me decide"; six checks at once reach the server at most four times a minute; one checksum asked twice is asked once. Broke the warned rule once: both "stops" tests failed.

## Done when
| Line | Status | Test |
|---|---|---|
| Bad checksum stops the copy in "Do it for me" | met | `safe-copy-both-ways` |
| Bad checksum stops the copy in "Let me decide" | met | `safe-copy-both-ways` |
| `docs/safe-files.md`: rules, link, day | met | read 29 Dec 2026 |
| No file content or name leaves the computer | met | `safe-check-tool`, service leak test |
| Limit, no internet, wrong key, slow, odd answers calm | met | `safe-files-service`, `safe-check` |

## Not done
- A real key and VirusTotal call. Add games and PortMaster not driven in the app. Windows and handheld not tried.

## If this breaks, look at
- `copyDecisionFor`/`safetyFor` (`src/core/safe-check.ts`): what stops a copy.
- `SafeFilesService.checkOne` and `turn()` (`src/main/safe-files-service.ts`): the limit and the queue.
