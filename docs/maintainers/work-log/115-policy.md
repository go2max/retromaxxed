# Issue 115: License and legal policy (content policy and credits)

## What it does

Documentation only, plus one test. Adds a plain content policy page, a credits file, and links to both from the README and the contributor guide. The licence (GPL-3.0, `LICENSE`) was already in place and is not changed.

## Files

- `docs/content-policy.md` (new): what may not be posted, what we do, how to ask for a takedown (Security tab, private report, "takedown request" in the first line), answer "within a few days", not legal advice.
- `CREDITS.md` (new): shipped libraries (from `package.json` dependencies, licences from each package's `package.json`), bundled programs (7-Zip 16.02 as printed by `7za i`, Electron 45.8.2), and data sources found in `data/*.json`, `scripts/` and the README. Unknown licences say "not found".
- `README.md`, `CONTRIBUTING.md`: links to both.
- `test/credits.test.ts` (new): 3 tests. Every `dependencies` name in `package.json` appears in `CREDITS.md`; 7-Zip and Electron named; both links present.

## Decisions

- Takedown route uses the existing private-report button in `SECURITY.md`. No email address was invented.
- Libraries that other libraries pull in are not each listed; `package-lock.json` has them. The test checks direct dependencies only.
- Data-source licences were not checked (no GitHub access from the build session), so they say "not found", except libretro-database (CC BY-SA 4.0, as stated in `scripts/build-cheat-index.mjs`).
- The 7-Zip and Electron licence texts for the bundled binaries are not in the repository: "not found".

## Tests and runs

- `test/credits.test.ts`: 3 pass. Broke it once (renamed `react-dom` in `CREDITS.md`): the dependency test failed. Restored.
- Typecheck and build pass. GitHub: no new jobs; the test runs in `npm test`.

## Not done or not tested

- Not checked by a lawyer. Data-source licences not verified online.
- The GitHub licence badge (Done when, first line) is met by the existing `LICENSE`; not seen on the host.

## Pull request text (not opened, per the owner's rule)

What: content policy page, credits file, links from README and CONTRIBUTING, credits test.
Tested: 3 tests in `test/credits.test.ts`.
Not tested: licences of data sources; GitHub display.
Done when: licence shown by host, met by existing `LICENSE` (not seen on host). Policy linked from README and CONTRIBUTING, met. Policy says what to do with ROMs or BIOS in an issue or pull request, met (step 1 and 2). Credits file exists, met.

## If this breaks, look at

- The credits test: a new entry in `package.json` `dependencies` needs a row in `CREDITS.md`.
- Links: the `(docs/content-policy.md)` and `(CREDITS.md)` targets in `README.md` and `CONTRIBUTING.md`.
