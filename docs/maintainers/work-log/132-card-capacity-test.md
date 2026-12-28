# Issue 132: Card capacity test ("Is this card's size real?")

- PR: #199 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/card-capacity.ts`, `src/main/tools/card-capacity.ts`, `src/renderer/src/tools/card-capacity/tool.tsx`, `tool.css`, `test/card-capacity.test.ts`

## What it does
Tool **Is this card's size real?** (Check and repair). Fills the free space of the roomiest partition with the app's own test files, reads every byte back after the card is taken out and put back in, and reports how much really holds data. Fake or faulty cards show as cut-off, wrap-around, read errors, or damage, with the first bad position.

## Decisions and why
- **Differs from the issue's raw, erasing test.** It does not erase, format, or need administrator rights. It writes one new folder with a random name, fills free space with files up to 1 GB, leaves 16 MB free.
- **Files already on the card are not protected.** A fake card can overwrite them. The preview and second confirmation warn about this and advise an empty card or copying files off first.
- Only the test's own files are removed.

## Not done or not tested
- Tests: `test/card-capacity.test.ts`, 37 tests, Linux only, on a simulated card.
- No real counterfeit or faulty card was used.

## If this breaks, look at…
- Wrong size result: `src/core/card-capacity.ts`. Warnings and cleanup: `src/main/tools/card-capacity.ts`.
