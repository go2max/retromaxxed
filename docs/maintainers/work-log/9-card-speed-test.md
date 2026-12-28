# Issue 9: How fast is this card?

- PR: #206 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/card-speed.ts`, `src/core/ledger.ts`, `src/main/tools/card-speed.ts`, `src/renderer/src/tools/card-speed/tool.tsx`, `tool.css`, `test/card-speed.test.ts`

## What it does
Tool **How fast is this card?** (Check and repair). After asking first:
- writes one temporary file of random data (up to 256 MB, less on a fuller card, always leaving 64 MB free; refused below 32 MB of test space), flushes it, reads it back and compares every chunk with SHA-256. A mismatch is a failure with no speed shown;
- writes and deletes 100 small files (4 KB each);
- removes everything it made, after a finish, a cancel or a failure.

## Decisions and why
- Names are saved on the computer before the first write, so an interrupted run can be cleaned up later by exact name. Only regular files with those names are removed.
- Refuses: drives that fail `checkDrive`, the sample card, a folder on this computer, a card with no open games part, a locked card.

## Not done or not tested
- **Not tested** on a real SD card, Windows or macOS.
- Preview, running, result and "left-over files" screens were not seen on a real card.

## If this breaks, look at…
- Test writes or cleanup: `src/core/card-speed.ts`. Left-over file record: `src/core/ledger.ts`.
- Run `test/card-speed.test.ts`.
