# 361: help texts (the words, jobs and problems)

**What it does.** Writes the text of the Help dictionary in `data/help/`: 137 words, 68 jobs and 42 problems in total, counting the five examples in `start.json`. Round 2 added the batch-7 features (damaged file list, Do it for me / Let me decide, complete and incomplete games, Join and shrink, CHD, second save copy, Known problems, I see an error, Check again, Set up my handheld, copy time, checksum, VirusTotal) and merged the black-screen entries into one. The reader in `src/core/help.ts` reads them. No screen is built here.

**Files.** `data/help/words-a.json`, `words-b.json`, `words-c.json`, `jobs-a.json`, `jobs-b.json`, `jobs-c.json`, `problems-a.json`, `problems-b.json`; `data/help/start.json` (one `where` changed from `library-page` to `games`, because its own body says "Open the Games page"); `test/help-coverage.test.ts`; `test/fixtures/help-phrases.json` (122 phrases with misspellings, each with the entry id it should find). The VirusTotal screen is not in the app yet, so its two words have no page (`where: null`).

**Decisions.** Every entry has `tried: "no"`: nothing has been run on a real handheld. Known problems use the six ids from `data/patches.json`, so the links match. Entries with no single page use `where: null` (only `system`).

**Sources.** Pages and tools: `src/renderer/src/Tabs.tsx`, each `tools/*/tool.tsx` (id, title, summary, labels). Most button names were checked by grep in the renderer source. Steps and facts: `docs/guide/*.md` (checked against the app's code by their own notes). Known problems: `data/patches.json`, including its proof lines. Limits: checklist of issue #305 ("nothing has been tried on a real one yet").

**Not done.** The search itself (the 60 phrases are test data only). The five-question test with a person who does not know the words. Entries on games or BIOS sources: none, on purpose.

**Done when (issue #361).**

| Line | State | Test |
|---|---|---|
| Every page and tool has a link | met (59 targets, 0 without) | `help-coverage.test.ts` "gives every page and tool at least one entry" |
| No link leads nowhere, no entry without a page or a reason | met | `help-coverage.test.ts` "points every where..." |
| Search finds at least 60 everyday phrases | data only; search not built here | `help-coverage.test.ts` checks the fixture's ids |
| A person who doesn't know the words finds five answers offline | not met: needs a person | none |

**Checks run.** `help-reader.test.ts` (8) and `help-coverage.test.ts` (4) pass. `npx tsc --noEmit` is clean. The coverage test was seen to fail on a bad `where` (a digit in a tool id, `ps1-cards`) before the regex was fixed.

**Not run.** `npm run build` and any screen check: no UI change.

**If this breaks, look at.** A new page or tool with no entry fails "gives every page and tool at least one entry". Renaming a tool id needs its `where` values updated. The regexes in the coverage test read `Tabs.tsx` and `tool.tsx`; if those files change shape, fix the regex first.

## Last round (batch-9)
- Tool problems (problems-tools.json) reworded to the exact screens. The ROM entry no longer names where to download games.
- VirusTotal words now point at the Safe files page (added as a checked screen in test/help-coverage.test.ts). New: free key, free limit, nothing known, couldn't ask, warned file, and how to get a key and check files. Never "safe" or "clean".
- Damaged card: "Don't write to this card" and how a card becomes free again. The block lifts only on a new check that says fine. The app does not repair cards.
- Not enough room on this computer: another drive, saves only, or a smaller set of consoles.
- HelpWord on "Set up my handheld" (heading) and on "games card" (note above Make a games card). Visible on the start screen: "Both are equally safe" is app text outside this branch.
- Checks: tsc clean; help tests 15/15; npm run build ok; screenshots: start screen at 1080 light and 640 dark.
