/*
 * The site's front page, and the facts every page shares: the site's address and the words search engines show.
 * Used by scripts/build-guide.mjs. Every claim here must also be true of the README.
 */
export const SITE_URL = 'https://retromaxxed.com/'
const REPO = 'https://github.com/go2max/retromaxxed'
export const HOME_DESCRIPTION =
  'A free, open-source app for Mac, Windows and Linux that backs up saves, tidies games and sets up SD cards for R36S-type retro handhelds.'

/** The site's own Google Analytics stream. It counts visits to the website only; the app has no such thing. */
export const VISITS_ID = 'G-49687XMP0X'
/** The EEA, the United Kingdom and Switzerland: visits from here are counted without a cookie. */
const NO_COOKIE_REGIONS = 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB CH'.split(' ')

/** Counts visits. Nothing for advertising, and the page works the same when it is blocked. */
export function visitTags() {
  return `<script async src="https://www.googletagmanager.com/gtag/js?id=${VISITS_ID}"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}
gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied',region:${JSON.stringify(NO_COOKIE_REGIONS).replace(/"/g, "'")}});
gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'granted'});
gtag('js',new Date());gtag('config','${VISITS_ID}',{allow_google_signals:false,allow_ad_personalization_signals:false});</script>`
}

/** Titles for search results, for pages people look for by their problem. The page's own heading stays as it is. */
export const SEARCH_TITLES = {
  'black-screen': 'R36S black screen: find the cause',
  'saves-gone': 'R36S saves gone: what to do first',
  'what-handheld': 'Which R36S or clone do I have?',
  'copy-old-card': 'How to back up an R36S SD card',
  'games-menu': 'R36S games go back to the menu',
  'new-system-card': 'Set up a new R36S system card',
  help: 'RetroMaxxed help: what each part of the app does'
}

/** A page's address on the site. The guide's own start page is guide.html, because index.html is the front page. */
export function fileOf(slug) {
  return slug === 'index' ? 'guide.html' : `${slug}.html`
}

/** The form that opens when a guide page didn't help. It names the page, so nobody has to type it. */
export function feedbackUrl(slug) {
  return `${REPO}/issues/new?template=guide-feedback.yml&page=${encodeURIComponent(slug)}`
}

/** The lines in <head> that search engines and link previews read. All values are already escaped. */
export function headTags(title, description, address) {
  return `<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${address}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="RetroMaxxed">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${address}">
<meta property="og:image" content="${SITE_URL}app-light.png">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="style.css">
${visitTags()}`
}

export function homeHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${headTags('RetroMaxxed: look after your R36S SD card', HOME_DESCRIPTION, SITE_URL)}
<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"RetroMaxxed","url":"${SITE_URL}"}</script>
</head>
<body class="front">
<a class="skip" href="#main">Skip to the page</a>
<header>
<a class="home" href="./">RetroMaxxed</a>
<nav class="top" aria-label="Site"><a href="guide.html">Guide</a><a href="${REPO}">GitHub</a></nav>
</header>
<main id="main">
<section class="hero">
<div>
<h1>Look after your handheld's SD card</h1>
<p class="lead">RetroMaxxed is a free app for the R36S and handhelds like it. Plug in the card to back up your saves, tidy your games and move to a newer system. You never need the command line.</p>
<p class="actions"><a class="button" href="${REPO}/releases/latest">Download the app</a> <a href="copy-old-card.html">Copy your card first</a></p>
<p class="small">For Mac, Windows and Linux. On a Mac, the first start needs <a href="first-start-mac.html">one extra step</a>.</p>
</div>
<picture>
<source srcset="app-dark.png" media="(prefers-color-scheme: dark)">
<img src="app-light.png" width="640" height="512" alt="The app with a sample card open. It says: Set up for an RK3326 or PX30 handheld.">
</picture>
</section>
<section>
<h2>Something wrong?</h2>
<ul class="problems">
<li><a href="black-screen.html">The screen is black</a></li>
<li><a href="saves-gone.html">My saves are gone</a></li>
<li><a href="games-menu.html">Games start, then go back to the menu</a></li>
<li><a href="what-handheld.html">I don't know which handheld I have</a></li>
<li><a href="never-format.html">My computer asks me to format the card</a></li>
</ul>
</section>
<section>
<h2>What it does</h2>
<dl>
<dt>Keeps your saves safe</dt>
<dd>It copies your saves to your computer and keeps older versions, so you can put one back.</dd>
<dt>Asks before it changes a card</dt>
<dd>You see what will change first. Tidying sets extra copies aside instead of deleting them.</dd>
<dt>Sets up new cards</dt>
<dd>It takes your games and saves from the old card to new ones, one step at a time.</dd>
<dt>Keeps things on your computer</dt>
<dd>You don't need an account, and your saves aren't sent anywhere.</dd>
</dl>
</section>
<section>
<h2>Will it work with mine?</h2>
<p>It's built and tested on a Tekko, an R36S clone with the RK3326 chip. Other RK3326 handhelds, such as the R36S and R36H, should work but haven't been tried yet. The app checks your card and tells you what it found.</p>
<p>This is an early version. Copy your card before you let any tool change it. RetroMaxxed doesn't include games or BIOS files, or link to them.</p>
</section>
</main>
<footer>
<p>Free and open source. <a href="${REPO}">See the code</a>, <a href="${REPO}/issues/new/choose">report a problem</a> or <a href="https://ko-fi.com/go2damax">support it on Ko-fi</a>. <a href="privacy.html">Privacy</a></p>
</footer>
</body>
</html>
`
}

/** A short page outside the guide: privacy, and the page for an address that doesn't exist. */
function shortPage(head, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${head}
</head>
<body class="front">
<header>
<a class="home" href="/">RetroMaxxed</a>
<nav class="top" aria-label="Site"><a href="/guide.html">Guide</a><a href="${REPO}">GitHub</a></nav>
</header>
<main id="main">
<section>
${body}
</section>
</main>
</body>
</html>
`
}

export function privacyHtml() {
  return shortPage(
    headTags('Privacy · RetroMaxxed', 'What the RetroMaxxed website counts, what the app sends, and how to opt out.', `${SITE_URL}privacy.html`),
    `<h1>Privacy</h1>
<h2>This website</h2>
<p>The website uses Google Analytics to count visits: which pages are opened, how far people scroll, which links out they press, which site they came from, the kind of device, and the rough area. Nothing is used for advertising.</p>
<p>It sets cookies to tell a new visit from a repeat one. In the European Economic Area, the United Kingdom and Switzerland it sets no cookies, but Google still gets a message that a page was opened.</p>
<p>You can block it with your browser or an ad blocker. Every page works the same without it.</p>
<p>GitHub hosts the site and logs visitors' network addresses for security.</p>
<h2>The app</h2>
<p>The app has no account, no tracking and no statistics. Your saves and games aren't sent anywhere. The <a href="${REPO}/blob/main/docs/code-signing-policy.md#privacy">list of what it contacts</a> is short, and it's in the code.</p>
<h2>Questions</h2>
<p>Ask on <a href="${REPO}/issues/new/choose">GitHub</a>. Anyone can read what you write there.</p>`
  )
}

/** GitHub Pages shows 404.html for an address that doesn't exist, at any depth, so its links start with a slash. */
export function notFoundHtml() {
  return shortPage(
    `<title>Page not found · RetroMaxxed</title>
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css">`,
    `<h1>This page isn't here</h1>
<p>The address may have changed. Try the <a href="/guide.html">guide</a>, or go to the <a href="/">front page</a>.</p>`
  )
}

/** A memory card, for the browser tab and search results. */
export const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="#2f5d50" d="M12 3h17l9 9v29a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4z"/><path fill="#fbfbf9" d="M14 8h3v8h-3zM20 8h3v8h-3zM26 8h3v8h-3zM21 23h4v5h5v4h-5v5h-4v-5h-5v-4h5z"/></svg>\n`

/** Added to the guide's own style sheet. */
export const HOME_STYLE = `
nav.top { display: flex; gap: 1.25rem; }
.feedback { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid var(--line); }
.front header, .front main, .front footer { max-width: 68rem; }
.front main { margin: 0 auto; padding: 0 1.25rem 3rem; }
.front section { max-width: 42rem; }
.front .hero { max-width: none; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); gap: 3rem; align-items: center; padding: 3.5rem 0 1.5rem; }
.front h1 { font-size: clamp(2rem, 4.5vw, 3rem); line-height: 1.1; text-wrap: balance; }
.lead { font-size: 1.15rem; }
.actions { display: flex; flex-wrap: wrap; gap: .75rem 1.25rem; align-items: center; margin-top: 1.5rem; }
.button { background: var(--accent); color: var(--bg); padding: .65rem 1.1rem; border-radius: 6px; font-weight: 600; text-decoration: none; }
.small { color: var(--muted); font-size: .92rem; }
.hero img { display: block; width: 100%; height: auto; border: 1px solid var(--line); border-radius: 8px; }
.problems { list-style: none; padding: 0; }
.problems li { margin: 0; border-bottom: 1px solid var(--line); }
.problems a { display: block; padding: .7rem 0; }
dt { font-weight: 600; margin-top: 1.1rem; }
dd { margin: .15rem 0 0; }
@media (max-width: 760px) { .front .hero { grid-template-columns: minmax(0, 1fr); gap: 2rem; padding-top: 2rem; } }
`
