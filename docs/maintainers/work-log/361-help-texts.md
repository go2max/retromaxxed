# 361: help texts (the words, jobs and problems)

**What it does.** Writes the text of the Help dictionary in `data/help/`: 121 words, 58 jobs, 38 problems, plus the five examples in `start.json` (one of them had a `where` fixed, see below). The reader in `src/core/help.ts` reads them. No screen is built here.

**Files.** `data/help/words-a.json`, `words-b.json`, `words-c.json`, `jobs-a.json`, `jobs-b.json`, `jobs-c.json`, `problems-a.json`, `problems-b.json`; `data/help/start.json` (one `where` changed from `library-page` to `games`, because its own body says "Open the Games page"); `test/help-coverage.test.ts`; `test/fixtures/help-phrases.json` (60 phrases, each with the entry id it should find).

**Decisions.** Every entry has `tried: "no"`: nothing has been run on a real handheld. Known problems use the six ids from `data/patches.json`, so the links match. Entries with no single page use `where: null` (only `system`).

**Sources.** Pages and tools: `src/renderer/src/Tabs.tsx`, each `tools/*/tool.tsx` (id, title, summary, labels). Most button names were checked by grep in the renderer source. Steps and facts: `docs/guide/*.md` (checked against the app's code by their own notes). Known problems: `data/patches.json`, including its proof lines. Limits: checklist of issue #305 ("nothing has been tried on a real one yet").

**Not done.** The search itself (the 60 phrases are test data only). The five-question test with a person who does not know the words. Entries on games or BIOS sources: none, on purpose.

**Done when (issue #361).**

| Line | State | Test |
|---|---|---|
| Every page and tool has a link | met (59 targets, 0 without) | `help-coverage.test.ts` "gives every page and tool at least one entry" |
| No link leads nowhere, no entry without a page or a reason | met | `help-coverage.test.ts` "points every where..." |
| Search finds 60 everyday phrases | data only; search not built here | `help-coverage.test.ts` checks the fixture's ids |
| A person who doesn't know the words finds five answers offline | not met: needs a person | none |

**Checks run.** `help-reader.test.ts` (8) and `help-coverage.test.ts` (4) pass. `npx tsc --noEmit` is clean. The coverage test was seen to fail on a bad `where` (a digit in a tool id, `ps1-cards`) before the regex was fixed.

**Not run.** `npm run build` and any screen check: no UI change.

**If this breaks, look at.** A new page or tool with no entry fails "gives every page and tool at least one entry". Renaming a tool id needs its `where` values updated. The regexes in the coverage test read `Tabs.tsx` and `tool.tsx`; if those files change shape, fix the regex first.
