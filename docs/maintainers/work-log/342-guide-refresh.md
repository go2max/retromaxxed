# Issue 342: Bring the Guide, README and Photobook up to Date

- PR: none. Branch `issue-342-guide-refresh`, pushed once for the coordinator.
- Files: `docs/guide/*.md` (new: `find-games`, `save-copies`, `share-saves`, `shared-library`, `wifi-handheld`, `computer-connect`, `theme-change`, `game-breaks`, `handheld-app`; rewritten: `mac-files`; edited: `index`, `games-menu`, `what-handheld`), `README.md`, `docs/photobook.md`, `docs/code-map.md`, `scripts/screenshots.mjs`, `docs/images/app-saves*.png`, `app-wifi*.png`, `test/guide-names.test.ts` (new), `test/guide-links.test.ts`, `docs/maintainers/work-log/README.md`.

## What it does
- Adds guide pages for things built since the guide was written, in short steps with the exact button names.
- Adds one page on the handheld app: what it adds to the card, every setting it can change, and how to remove it.
- README: the "What works today" list now names the newer features in the app's own words.
- Photobook: a Saves picture and a Wi-Fi picture, light and dark, from the sample card only.
- Test: every **bold** name on a guide page must appear in the app's source or data, or be on a short allowed list with a reason.

## Decisions and why
- "Let this computer connect" says it is not in the app yet. Only the handheld's side is written (`src/core/ssh-access.ts`, `apply_ssh`).
- "Shared library" says only that it is not open yet.
- "Changing the theme" covers the app's Colours choice, the handheld's pictures and sounds, and the handheld app's backgrounds. Issue #34 has no note in the work log, so this is a best reading.
- Check dates: pages not re-read against the code keep their old date. New and rewritten pages say 2026-12-29.
- Quoted app sentences were corrected to match the code. The check said "RK3326 or PX30", not "an RK3326 chip".

## Not done or not tested
- Nothing was run on a real card or a real handheld. Every new page says so.
- Not covered, because they are not in the issue: Cheats, Duplicates set-aside, Logs sharing, Play, Hardware, Backup restore and the other Tools. These still have no guide page.
- "Yes, add it" prompt for the handheld app is not in the app: the button is "Add it to this card" (see `HandheldTab.tsx`).
- Pictures: the script was run in this environment. It now gets past the Artwork step (rows are scrolled before waiting for a picture; the Undo button choice is made by name). It still stops at the Move to a new system practice step (a Next button stays disabled), which is older code. Only `app-saves*.png` and `app-wifi*.png` were kept; the older pictures were regenerated but not reviewed, so they were restored to the committed ones. The two new pictures show the top of each tab only.
- The bold-name test checks that a name appears in the source, not that it is on the same screen.

## Done when
| Line | Result | Test or check |
|---|---|---|
| Every page with more than one step has a guide page or doesn't need one, listed | Met for the issue's list. Pages not in the list are named above under "Not done". | Read by hand |
| No page names something that was dropped | Met for bold names and the quotes fixed above. Not checked for every sentence. | `test/guide-names.test.ts` |
| The link check passes | Met | `test/guide-links.test.ts` (22 pages) |

## If this breaks, look at…
- A guide button name no longer matches the app: `test/guide-names.test.ts`. Fix the page, or the allowed list with a reason.
- A page does not build: `scripts/build-guide.mjs`. Nested bullets are refused; write steps flat.
- Picture names changed: `scripts/screenshots.mjs` (the Saves and Wi-Fi blocks after the Backup picture).
