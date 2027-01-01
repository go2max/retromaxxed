# The site's front page, and fixes for search

## What it does
- `retromaxxed.com` opens on a front page: what the app is, a download button, and links to the most common problems. The guide's start page moved to `guide.html`.
- Links between guide pages work. Before, they named the Markdown file (`black-screen.md`), which the site does not have.
- Every page has its own title, description and address for search engines. There is a site map and a `robots.txt`.
- Every guide page asks what was missing. The link opens a GitHub form with the page's name filled in.

## Files
- `scripts/site-home.mjs` (front page, search titles, shared head lines), `scripts/build-guide.mjs`, `.github/workflows/pages.yml`.
- `.github/ISSUE_TEMPLATE/guide-feedback.yml`, `docs/images/site-light.png`, `docs/images/site-dark.png`.
- `test/community-page.test.ts`: reads the guide start page at its new name.
- `test/site-home.test.ts`: every link, title, description and address on the built site.

## Decisions and why
- Visits are counted with Google Analytics since 2027-01-01, on the owner's word (`visitTags`). Nothing for advertising, and no cookies in the EEA, the United Kingdom and Switzerland. `privacy.html` says so; keep the two the same.
- Google checks ownership with a TXT record at the domain's registrar, and Bing with a CNAME record. Removing either ends the access.
- The feedback form needs a GitHub account, because the site has no server of its own.
- The pictures are the app's sample card. `scripts/screenshots.mjs` does not take them.

## Not done or not tested
- Viewed in Chromium only: 1200 px light and dark, and 390 px.
- Every page names `retromaxxed.com` as its address, so the domain must work before this is published.

## If this breaks, look at…
- A wrong address: `SITE_URL` and `fileOf` in `scripts/site-home.mjs`.
