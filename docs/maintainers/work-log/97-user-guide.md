# 97: Plain-English guide and its site

## What it does
- `docs/guide/` holds 13 short pages for owners who have never used GitHub: start here, what handheld you have, copying your old card, never clicking Format, setting up a new system card, two cards, bringing games and saves over, saves gone, black screen, games that drop back to the menu, hidden Mac files, smoother games, and asking for help.
- `scripts/build-guide.mjs` turns those pages into plain HTML: a menu, a search box, light and dark colours, and a small search index. No packages, no outside service. Pages read with JavaScript off; only search needs it.
- `test/guide-links.test.ts` is the link checker. It runs in the Check workflow as part of `npm test`.
- `.github/workflows/pages.yml` publishes the site to GitHub Pages, on pushes to `main` only.

## Files
- `docs/guide/*.md`, `scripts/build-guide.mjs`, `scripts/build-guide.d.mts` (types for the test), `test/guide-links.test.ts`, `.github/workflows/pages.yml`.
- `package.json` (one script: `guide`), `.gitignore` (`_site/`), `README.md` (one link line).

## Decisions and why
- Every fact comes from the app's code, its docs or the work log. Where no source was found, the page leaves it out (for example, goodluckOS and the clone list from the issue text are not in the code, so they are not in the guide).
- Each page carries one line: "Checked against the app's code on <date>. Not tried on a real handheld yet." The test requires it on every page.
- The checker refuses: broken internal links, anchors that do not exist, outside links except the project's own GitHub, links whose address names a game, BIOS or download, sentences that tell someone to turn off a safety check, raw HTML, tables, and skipped heading levels. Each problem is reported as file, line and message.
- The search is a plain word match, in the page, from an index the script builds. The same function is used by the test and by the page script.

## Not done or not tested
- Not tried on a real handheld. The steps match the code and notes only.
- Pages are not yet live. Publishing needs the owner (see below).
- Viewed by screenshot at 1080 px and 400 px, light and dark, in Chrome. Not tested in Safari or Firefox.
- The Pages workflow has not run.

## Owner steps to publish
1. In the repository on GitHub, open **Settings**, then **Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**. Save.
3. Merge this change into `main`. The **Guide site** workflow then publishes it.
4. The address appears on the Pages settings page and in the workflow run.

## If this breaks, look at…
- A check fails on a page: the message names the file and line. Rules are in `collectProblems` in `scripts/build-guide.mjs`. Run `npm run guide` to see them without the test.
- Search finds nothing: `searchPages` and the index in `buildSite`. Test: `test/guide-links.test.ts`.
- The site does not publish: `.github/workflows/pages.yml`, and Pages set to GitHub Actions.
