# 362 Safe Files: checksum check before a copy

**Status: built, except a real key on a real computer.** The rules, the queue, the key, the screens, "Check this card", Add games, PortMaster and both ways are in. A real key was not tested: this test computer's keyring does not answer Electron, so the app refuses to save a key here (the refusal was seen in the app).

## What it does
- Asks VirusTotal, one checksum at a time, whether scanners warn about a file. Only the SHA-256 is sent, after a yes.
- Words: "Nobody reported a problem", "Not known there. That is not the same as safe.", "4 of 74 scanners warn: don't use it", "Couldn't ask (...)", "Not checked". Never "safe" or "clean".
- A warned file is not copied and says why. A program with no answer yet waits; a game or archive goes on and is marked. No key, no yes or no internet blocks nothing and says "Not checked".
- "Check this card" on the check-up page: programs, then archives, then games. Pause at the free limit with the time it goes on; Stop; Continue after a restart (the run is saved per card).

## Files
- `src/core/safe-files.ts`, `src/core/safe-check.ts`: words, copy rules, limits, list order, saved run, "what it means for copying".
- `src/main/safe-files-service.ts`, `src/main/safe-files-keys.ts`, `src/main/safe-files-ipc.ts`, `src/main/safe-files-gate.ts`.
- `src/main/tools/safe-check.ts` (tool `safe-check`: status, start, continue, lookUp).
- `src/main/tools/game-importer.ts`, `src/main/tools/portmaster-install.ts`: the gate on each file before a copy.
- `src/renderer/src/safe-files/SafeFilesSettings.tsx` ("Safe files" in the side panel), `src/renderer/src/tools/check-up/SafeCheck.tsx`.

## Decisions
- The key lives in the system's safe storage. On Linux a plain-text or unknown backend counts as "can't protect": saving is refused.
- Redirects are refused; answers over 256 KB are refused; 15 s timeout. The test-only address (`RK3326_SAFE_FILES_TEST_BASE`) works only for 127.0.0.1 in a development run.
- Both ways: "Do it for me" checks all three kinds and folds the list; "Let me decide" adds a tick per kind and shows each SHA-256 (`docs/maintainers/filling-in.md`).

## VirusTotal terms (read 29 Dec 2026)
- Public API: free for consumers; not for commercial products; not a substitute for antivirus. https://docs.virustotal.com/docs/api-overview . Limits 4 a minute, 500 a day: `FREE_LIMITS`.

## Tests and runs
- 87 tests in the safe-files, safe-check, help-gate runs; tool tests use a local server. A break in the service makes the leak test fail (checked once).
- Real app (Electron, xvfb, made-up files and a test server): settings screen, check with no key, and results from a saved check. Pictures: `work/362/shots` (scratch folder, not in git).

## Not done / not tested
- A real key, a real VirusTotal call, and the pause and continue screens in the real app (only in tool tests).
- Add games and PortMaster were not driven in the app (native file picker); their refusal logic is in `test/safe-check-copy.test.ts`.
- The key page link (`https://www.virustotal.com/gui/my-apikey`) was not opened from the app here.
- Not tested on Windows or a real handheld.

## If this breaks, look at
- `copyDecision` and `safetyFor` (`src/core/safe-files.ts`, `src/core/safe-check.ts`): what stops a copy.
- `SafeFilesService.check` (`src/main/safe-files-service.ts`): queue, limit, stop; `readAnswer` must keep odd answers odd.
- `safe-check.ts` tool `cont`: the one loop that asks the server.

## Added 29 December 2026: both ways, one request at a time, the rules in writing
- **Both ways proved:** `test/safe-copy-both-ways.test.ts`. A made-up bad checksum stops the copy in "Do it for me" and in "Let me decide" (the copy asks Safe Files again, whatever the check page asked). Broke the warned rule once: both tests failed.
- **Fixed a real gap:** two checks at once (Add games and Check this card) could both pass the 4-a-minute gate before either was counted. Requests now run one at a time, the slot is counted before each request, and a checksum asked twice at once is asked of the server once. Queue saves also run one at a time (two saves shared one temporary file).
- **Rules:** `docs/safe-files.md` quotes VirusTotal's public page (read 29 Dec 2026): 500 a day, 4 a minute, not in commercial products, not in business workflows that add no files. The app is free (GPL-3.0), for one person's own cards. The "business workflow" reading is a judgment; see the open question in that file.
- Not done: a real key and a real VirusTotal call (never tried, by rule).

## Done when (for the coordinator's pull request)
| Line | Status | Test |
|---|---|---|
| Bad checksum stops the copy in "Do it for me" | met | `safe-copy-both-ways`: "Do it for me" |
| Bad checksum stops the copy in "Let me decide" | met | `safe-copy-both-ways`: "Let me decide" |
| `docs/safe-files.md` with the rules, link and day | met | (read page, 29 Dec 2026) |
| No file content or name leaves the computer | met earlier | `safe-check-tool`, "the key is never in the window's view" and the service leak test |
| Limit, no internet, wrong key, slow, odd answers handled calmly | met earlier | `safe-files-service`, `safe-check` |
| Terms of the public service allow this use; source linked | met as a reading; open question in the doc | `docs/safe-files.md` |
