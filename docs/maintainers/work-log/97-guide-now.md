# 97: The guide says what the app does today (first version)

## What it does
- Checked the guide's button names and steps against the app's code. Fixed what was wrong.
- Added 11 pages for features from 29 and 30 December that had no page: copy saves over Wi-Fi, deleted saves,
  letting games rest, storing games as zip, button layouts and borders, one copy per game (language and region),
  the problem list, the map of the card, downloading a system, RetroAchievements, and "Is this the card called ...?".
- Each page's "Checked against the app's code on" line is its last line (2026-12-30 where checked this time).

## Files
- `docs/guide/*.md` (11 new, most of the others edited), `docs/guide/index.md`.
- `scripts/build-guide.mjs` (site menu, `NAV_ORDER`), `test/guide-links.test.ts` (page count 44).
- `docs/releases/v0.1.0.md` (features, what was not tried), `docs/how-it-fits-together.md`.

## Wrong statements found (old, then new)
- Set-up page: "The same card goes on without a second ERASE after a stop" was right only for a stop, a declined
  password and a failed write. A card taken out, or the app closed and opened again, needs ERASE typed again.
  "Put the same card back and press the button" now says to type ERASE again.
- New-system page: "tick a box before it writes" now says tick the box, type ERASE, press Write (with the card's name).
- Games card page: "Make a games card only shows on an ArkOS card" is wrong. It also shows under "Use this card for
  games" on other cards, and on the start page.
- Games menu page: "Turn on recording" is "Record play time and games that won't start" under Recording.
- Help page: "Copy a short card report" is the **Copy card report** button at the top of a card's page.
- Handheld app and SSH pages: "the card's app is 0.2.0, a fix is on the way in 0.3.0" is old. The helper version
  is 0.3.0, and the SSH fix for original ArkOS is on main (da2787c).
- Duplicates page: "tick Set aside on each copy" is now "choose the copy to keep, then tick the copies to set aside".
- Copy-old-card page: the Backup tab copies start-up files, not hardware files.
- Two-cards page: ROMS2 is suggested when the system runs with two cards, not because the card is called EASYROMS.
- What-handheld page: the unknown-chip answer is "The hardware files do not show a chip we can name."
- How-it-fits-together: duplicates and find-a-game already exist in the app.

## Not done or not tested
- Nothing was run on a real handheld or with real cards. No new screenshots.
- Not checked this time, old dates kept: never-format, first-start-mac, shared-library.
- App text, not changed here: the "Let games rest" screen says "Free up space", and no button has that name.

## If this breaks, look at…
- `test/guide-names.test.ts`: a bold name on a page that the app does not show. Remove the bold or fix the name.
- `scripts/build-guide.mjs` `NAV_ORDER`: a new page is missing from the menu until it is listed there.
