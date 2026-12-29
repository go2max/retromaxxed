# 362 Safe Files: checksum check before a copy

**Status: partly built.** The rules, the queue, the service and their tests are done. The screens, the wiring into Add games, PortMaster, tools and the check-up page, and the real-app run are not built yet.

## What it does
- Asks VirusTotal, one checksum at a time, whether scanners warn about a file. Only the SHA-256 is sent.
- Plain states: "Nobody reported a problem", "Not known there. That is not the same as safe.", "3 of 70 scanners warn: don't use it", "Couldn't ask (reason)", "Not checked". Never "safe" or "clean".
- A warned file is never copied. Programs wait until they have an answer. Games and archives may go on and are marked later.
- Free limits (4 a minute, 500 a day) sit in one place, `FREE_LIMITS` in `src/core/safe-files.ts`. At the limit the queue pauses and says when it goes on.

## Files
- `src/core/safe-files.ts`: states, copy rules, limits, strict reading of answers.
- `src/main/safe-files-service.ts`: queue file, pacing, the one fixed host, redirect refusal, size and time limits, the person's key through safe storage.
- `test/safe-files.test.ts`, `test/safe-files-service.test.ts`: 39 tests against a local test server. No file goes anywhere else.

## VirusTotal terms (read 29 Dec 2026)
- Public API limits: 4 requests a minute, 500 a day. https://docs.virustotal.com/reference/public-vs-premium-api
- The public API is "a free service, available for any website or application that is free to consumers". It "must not be used in commercial products or services", and "can not be used as a substitute for antivirus products". https://docs.virustotal.com/docs/api-overview
- Header: `x-apikey`. Endpoint: `GET /api/v3/files/{sha256}`. https://docs.virustotal.com/reference/files
- Terms page: https://docs.virustotal.com/docs/terms-of-service (the fetched copy had no clause text; not verified further).
- Consequence: the app must stay free for consumers, must not present this as antivirus, and must not be sold. Each user brings their own key. Attribution: no requirement found.

## Decisions
- The key is stored by the system's safe storage. If the system can't protect it, saving is refused.
- Redirects are refused, never followed. Answers over 256 KB are refused. Requests time out at 15 seconds.
- A wrong key, a limit, a server error and no internet all show as "Couldn't ask", never as fine.
- Stop works from the first moment, including before the request starts.

## Not done
- No screens, no "Yes, add it" consent card in the app. The consent text exists in the service (`SafeFilesService.consentText`).
- No wiring into Add games, PortMaster, tools, or "Check this card".
- No "Look it up yourself" button. The link builder exists (`SafeFilesService.lookupLink`).
- No real-app run, no screenshots at 640 or 1080, no light or dark check.
- The "Do it for me" and "Let me decide" ways are not built.
- Not tested on Windows.

## If this breaks, look at
- `copyDecision` in `src/core/safe-files.ts`: the rule that stops a copy.
- `SafeFilesService.check` in `src/main/safe-files-service.ts`: the queue, the pacing and the stop button.
- `readAnswer`: odd answers must stay "odd", never "fine".
