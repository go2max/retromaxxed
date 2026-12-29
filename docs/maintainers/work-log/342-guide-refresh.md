# Issue 342: Bring the Guide, README and Photobook up to Date

- PR: none. Branch `issue-342-guide-refresh`, pushed once for the coordinator.
- Files: `docs/guide/*.md` (new: games-card, pictures, ports, cheats, duplicates, play, logs, put-backup-back, app-closed, find-games, save-copies, share-saves, shared-library, wifi-handheld, computer-connect, theme-change, game-breaks, handheld-app; rewritten: mac-files, computer-connect, save-copies), `docs/guide/index.md`, `README.md`, `docs/photobook.md`, `docs/code-map.md`, `scripts/screenshots.mjs`, `docs/images/app-saves*.png`, `app-wifi*.png`, `test/guide-names.test.ts` (new), `test/guide-links.test.ts`, `docs/maintainers/work-log/README.md`.

## What it does
- Guide pages for the features in the app now, in short steps with the exact button and tab names.
- SSH page: the Tools tool "Let this computer connect" (ssh-switch), with a note that a fix is planned for handheld app 0.3.0. Nothing tried on a real handheld.
- Automatic save copies (#142) are described as on by default, per card, with "Turn copies off for this card".
- README and the photobook: the new features, and two new pictures (Saves, Wi-Fi), light and dark.
- `guide-names` test: each **bold** name on a guide page must be in the app's source or data, or on a short allowed list with a reason.

## Decisions and why
- Pictures are scrolled to the section each caption names; captions say only what is visible.
- Pages not re-read against the code keep their old date. New and rewritten pages say 2026-12-29.
- Practice move flow: the "Download it" step asks for a hash or a tick box. The script ticks the box. It is not stuck for a person.

## Not done or not tested
- Nothing run on a real card or handheld. Each page says so.
- Older pages were checked for names and tool titles, not sentence by sentence.
- Not covered: the Hardware tab, Tools generally, Backup restore's full flow, Logs sharing.
- The games-card page follows the app's text; the handheld steps are the app's own words.
- The screenshot script was run through to the end on a fresh profile (exit 0).

## Done when
| Line | Result | Test or check |
|---|---|---|
| Pages for every feature on the issue's list | Met (games card, pictures, ports, cheats, duplicates, play, logs, put-back, app closing, filters, auto copies, SSH) | Read against source |
| No page names something dropped | Met for bold names and the sentences fixed (password readable, tools folder, Advanced) | `test/guide-names.test.ts` |
| The link check passes | Met (31 pages) | `test/guide-links.test.ts` |
| Photobook pictures both themes, looked at | Met for the two new pictures; old ones restored, not reviewed | Looked at by eye |

## If this breaks, look at…
- A guide button name no longer matches: `test/guide-names.test.ts`. Fix the page or the allowed list.
- A page does not build: `scripts/build-guide.mjs`. Write steps flat, with no nested bullets.
- Pictures: `scripts/screenshots.mjs`. Use a new HOME folder per run, because the Move progress is kept.
