# Support link

## What it does
People can support the project on Ko-fi. The link is in three places: the Sponsor button on GitHub, the README, and Settings, About in the app. Nothing in the app is locked behind it, and the app never asks for money by itself.

## Files
- `.github/FUNDING.yml`: the GitHub button.
- `README.md`: one line under "Want to help?".
- `src/main/index.ts`: `SUPPORT_PAGE` and `links:support`. `src/preload/index.ts`: `openSupport`.
- `src/renderer/src/Settings.tsx`: the link in `AboutPart`.
- `test/support-link.test.ts`: all three places name the same page.

## Decisions and why
- The address is fixed in the main process. The window only asks for it to be opened.
- GitHub Sponsors is planned too. It is left out until that page is live, so no link is dead.

## Not done or not tested
- The Ko-fi page itself was not checked from the build machine: Ko-fi refuses automated visits.

## If this breaks, look at…
- The link opens the wrong page: `SUPPORT_PAGE`, then `.github/FUNDING.yml`.
