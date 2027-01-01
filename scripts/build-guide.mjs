#!/usr/bin/env node
/*
 * Turns docs/guide/*.md into a plain static site: one HTML page per Markdown file, a menu, a search index and a
 * search box, and light and dark colours. No packages. The one outside service counts visits (visitTags in
 * site-home.mjs). Pages work with JavaScript off; only the search and the counting need it.
 *
 * Usage: node scripts/build-guide.mjs [output folder]   (default: _site)
 *
 * The same functions are used by test/guide-links.test.ts, so a page that the site cannot build is a failing check.
 * Only the small Markdown subset below is allowed. Anything else is reported with its file and line.
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readHelpFiles } from '../src/core/help.ts'
import { communityPageShown, COMMUNITY_PAGE_ID } from '../src/core/community-tools.ts'
import { FAVICON, feedbackUrl, fileOf, headTags, HOME_STYLE, homeHtml, notFoundHtml, privacyHtml, SEARCH_TITLES, SITE_URL } from './site-home.mjs'

export const GUIDE_DIR = fileURLToPath(new URL('../docs/guide/', import.meta.url))
const IMAGES_DIR = fileURLToPath(new URL('../docs/images/', import.meta.url))
export const HELP_DIR = fileURLToPath(new URL('../data/help/', import.meta.url))
export const CHECKED_TEXT = "Checked against the app's code on "
export const NOT_TESTED_TEXT = 'Not tried on a real handheld yet.'
/** The only outside address a page may link to. */
export const ALLOWED_EXTERNAL = ['https://github.com/go2max/retromaxxed/']
/** Words a link address must never contain: game files, BIOS files and the sites that offer them. */
const FORBIDDEN_HREF = /rom|bios|emu|\.(zip|7z|rar|iso|chd|bin|img)(\W|$)/i
/** The app's own repository address: its name contains "rom", which is not a game link. Only this prefix is set aside. */
const OWN_REPOSITORY = /^https:\/\/github\.com\/go2max\/retromaxxed(?=[/?#]|$)/
/** A sentence that tells someone to switch a safety check or warning off. */
const SAFETY_OFF = /\b(turn|switch|untick|disable|skip)\w*\s+(off|out)\b[^.\n]{0,60}\b(check|checks|safety|warning|protection|lock)\b/i
const SAFE_SLUG = /^[a-z0-9-]+$/

/** Turns heading text into an anchor id. Plain letters, digits and hyphens only. */
export function headingId(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
}

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** A link between guide pages names the Markdown file; on the site it must name the built page. */
function siteHref(href) {
  const own = /^([a-z0-9-]+)\.md(#.*)?$/.exec(href)
  return own ? fileOf(own[1]) + (own[2] ?? '') : href
}

/** Inline Markdown: `code`, **bold**, *italic* and [text](address). Everything else is plain text. */
export function inline(text) {
  const codes = []
  let s = text.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(`<code>${escapeHtml(code)}</code>`)
    return `\u0000${codes.length - 1}\u0000`
  })
  s = escapeHtml(s)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => `<a href="${siteHref(href).replace(/"/g, '%22')}">${label}</a>`)
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>')
  return s.replace(/\u0000(\d+)\u0000/g, (_, n) => codes[Number(n)])
}

/** Plain words of one line of inline Markdown, for search. */
export function plain(text) {
  return text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
}

/**
 * Reads one page. Returns its blocks, headings, links and every problem found, each with its line number.
 * `problems` never stops the reading: every problem is kept, and reported after the whole page is read.
 */
export function parsePage(source) {
  const lines = source.split(/\r?\n/)
  const problems = []
  const headings = []
  const blocks = []
  const links = []
  const ids = new Map()
  let para = null
  let list = null

  const flush = () => {
    para = null
    list = null
  }

  lines.forEach((raw, i) => {
    const n = i + 1
    const line = raw.trimEnd()
    if (line.trim() === '') return flush()

    if (/^(<|\||>|```|!\[)/.test(line)) {
      problems.push({ line: n, message: 'Markdown not allowed here: use headings, paragraphs, lists, bold, italic, code and links only.' })
      return flush()
    }

    const h = /^(#{1,6}) (.+)$/.exec(line)
    if (h) {
      flush()
      const level = h[1].length
      const text = h[2].trim()
      let id = headingId(plain(text))
      if (!id) problems.push({ line: n, message: 'Heading has no words the anchor can use.' })
      if (ids.has(id)) {
        const k = ids.get(id) + 1
        ids.set(id, k)
        id = `${id}-${k}`
      } else ids.set(id, 1)
      headings.push({ level, text: plain(text), id, line: n })
      blocks.push({ type: 'h', level, id, html: inline(text) })
      return
    }

    const ul = /^- (.+)$/.exec(line)
    const ol = /^\d+\. (.+)$/.exec(line)
    if (ul || ol) {
      const kind = ul ? 'ul' : 'ol'
      if (!list || list.kind !== kind) {
        flush()
        list = { type: 'list', kind, items: [] }
        blocks.push(list)
      }
      list.items.push(inline((ul || ol)[1]))
      return
    }

    if (/^\s/.test(raw)) {
      problems.push({ line: n, message: 'Indented line: write each step on its own line, with no leading spaces.' })
    }
    if (!para) {
      para = { type: 'p', html: '' }
      blocks.push(para)
      para.html = inline(line)
    } else {
      para.html += ' ' + inline(line)
    }
    list = null
  })

  // Links and bare addresses. A link's address is checked here; text outside links may not hold a bare address.
  lines.forEach((raw, i) => {
    const n = i + 1
    const found = [...raw.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)]
    for (const m of found) links.push({ label: m[1], href: m[2], line: n })
    const bare = raw.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '').replace(/`[^`]*`/g, '')
    if (/https?:\/\/|www\./i.test(bare)) problems.push({ line: n, message: 'Bare web address: wrap it in a link with words.' })
    if (SAFETY_OFF.test(raw)) problems.push({ line: n, message: 'Never tell anyone to turn off a safety check or warning.' })
  })

  const levels = headings.map((h) => h.level)
  if (headings.length === 0) problems.push({ line: 1, message: 'Page has no heading.' })
  else if (levels[0] !== 1) problems.push({ line: headings[0].line, message: 'The first heading must be a single #.' })
  headings.forEach((h, k) => {
    if (h.level === 1 && k > 0) problems.push({ line: h.line, message: 'Only one # heading per page.' })
    if (k > 0 && h.level > levels[k - 1] + 1) problems.push({ line: h.line, message: `Heading jumps from ${levels[k - 1]} to ${h.level}.` })
  })

  return { blocks, headings, links, problems, title: headings[0]?.text ?? '', lines }
}

/** Every problem with the guide's pages, as file, line and message. Empty when the guide is sound. */
export function collectProblems(pages) {
  const out = []
  const names = new Set(pages.map((p) => p.name))
  const anchorsOf = new Map(pages.map((p) => [p.name, new Set(parsePage(p.source).headings.map((h) => h.id))]))
  for (const page of pages) {
    const where = (line, message) => out.push({ file: page.name, line, message })
    const parsed = parsePage(page.source)
    for (const p of parsed.problems) where(p.line, p.message)
    if (!SAFE_SLUG.test(page.name.replace(/\.md$/, ''))) where(1, 'File name must use lower-case letters, digits and hyphens only.')

    const checked = parsed.lines.map((l, i) => [l, i + 1]).filter(([l]) => l.includes(CHECKED_TEXT))
    if (checked.length !== 1) where(checked[0]?.[1] ?? 1, `Needs one line that says when the page was checked: "${CHECKED_TEXT}<date>. ${NOT_TESTED_TEXT}"`)
    else if (!new RegExp(`${CHECKED_TEXT}\\d{4}-\\d{2}-\\d{2}\\. ${NOT_TESTED_TEXT.replace(/\./g, '\\.')}`).test(checked[0][0])) {
      where(checked[0][1], 'The check line must give a date as YYYY-MM-DD and say the page is not tried on a real handheld yet.')
    }

    for (const link of parsed.links) {
      const { href, line } = link
      if (/^[a-z]+:/i.test(href)) {
        if (!ALLOWED_EXTERNAL.some((prefix) => href.startsWith(prefix))) where(line, `Link to an address that is not allowed: ${href}`)
        else if (!href.startsWith('https://')) where(line, `Link must use https: ${href}`)
        if (FORBIDDEN_HREF.test(href.replace(OWN_REPOSITORY, ''))) where(line, `Link address names a game, BIOS or download: ${href}`)
        continue
      }
      if (href.startsWith('#')) {
        if (!anchorsOf.get(page.name)?.has(href.slice(1))) where(line, `No heading on this page for ${href}`)
        continue
      }
      const [file, anchor] = href.split('#')
      if (!file || !file.endsWith('.md') || file.includes('/') || file.includes('\\') || file.startsWith('.')) {
        where(line, `Internal link must name a page in this guide: ${href}`)
        continue
      }
      if (!names.has(file)) {
        where(line, `Broken internal link: ${file} does not exist`)
        continue
      }
      if (anchor !== undefined && !anchorsOf.get(file)?.has(anchor)) where(line, `No heading ${anchor} in ${file}`)
    }
  }
  return out
}

/** Search: every word typed must appear in a page's title, headings or text. Titles count most. */
export function searchPages(entries, query) {
  const words = query.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean)
  if (words.length === 0) return []
  const hits = []
  for (const e of entries) {
    const title = e.title.toLowerCase()
    const heads = e.headings.join(' ').toLowerCase()
    const body = e.text.toLowerCase()
    let score = 0
    let ok = true
    for (const w of words) {
      if (title.includes(w)) score += 6
      else if (heads.includes(w)) score += 3
      else if (body.includes(w)) score += 1
      else {
        ok = false
        break
      }
    }
    if (ok) hits.push({ slug: e.slug, title: e.title, score })
  }
  return hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
}

const NAV_ORDER = [
  'index',
  'what-handheld',
  'copy-old-card',
  'never-format',
  'new-system-card',
  'two-cards',
  'bring-over',
  'saves-gone',
  'black-screen',
  'games-menu',
  'mac-files',
  'smoother-games',
  'ask-for-help',
  'card-problem-list',
  'deleted-saves',
  'card-map',
  'download-system',
  'one-copy-per-game',
  'let-games-rest',
  'add-games',
  'store-games-zip',
  'copy-saves-wifi',
  'compare-saves-wifi',
  'computer-internet',
  'button-layouts-borders',
  'retroachievements',
  'card-name-question',
  'kept-backups',
  'help'
]

const STYLE = `
:root { color-scheme: light dark; --bg: #fbfbf9; --fg: #1d1d1b; --muted: #5b5b57; --line: #d8d8d2; --accent: #2f5d50; --code: #efefea; }
@media (prefers-color-scheme: dark) { :root { --bg: #161715; --fg: #ecece7; --muted: #a4a49d; --line: #393a36; --accent: #8fc4b2; --code: #242521; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 17px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
a { color: var(--accent); }
.skip { position: absolute; left: -999px; }
.skip:focus { left: 1rem; top: 1rem; background: var(--bg); padding: .4rem .6rem; border: 1px solid var(--line); }
header { border-bottom: 1px solid var(--line); padding: 1rem 1.25rem; display: flex; flex-wrap: wrap; gap: .75rem 1.5rem; align-items: center; justify-content: space-between; max-width: 60rem; margin: 0 auto; }
header a.home { color: var(--fg); font-weight: 600; text-decoration: none; }
.search[hidden] { display: none; }
.nowrap { white-space: nowrap; }
.search input { font: inherit; padding: .35rem .5rem; border: 1px solid var(--line); background: var(--bg); color: var(--fg); min-width: min(18rem, 100%); }
.search ul { list-style: none; padding: 0; margin: .4rem 0 0; }
.search li { margin: .2rem 0; }
.layout { display: grid; grid-template-columns: 14rem minmax(0, 1fr); gap: 0 3rem; max-width: 60rem; margin: 0 auto; padding: 0 1.25rem; }
nav.menu { padding: 2rem 0; border-right: 1px solid var(--line); padding-right: 1.5rem; }
nav.menu ol { list-style: none; margin: 0; padding: 0; }
nav.menu li { margin: 0 0 .55rem; }
nav.menu a { text-decoration: none; }
nav.menu a[aria-current="page"] { font-weight: 600; color: var(--fg); }
main { padding: 2rem 0 4rem; max-width: 40rem; }
h1 { font-size: 2rem; line-height: 1.2; margin: 0 0 1rem; }
h2 { font-size: 1.3rem; margin: 2.2rem 0 .6rem; padding-top: 1.2rem; border-top: 1px solid var(--line); }
h3 { font-size: 1.05rem; margin: 1.6rem 0 .4rem; }
p, li { margin: .6rem 0; }
ul, ol { padding-left: 1.4rem; }
li { margin: .45rem 0; }
code { background: var(--code); padding: .05rem .3rem; font-size: .92em; border-radius: 2px; overflow-wrap: anywhere; }
footer { border-top: 1px solid var(--line); color: var(--muted); font-size: .9rem; padding: 1.2rem 1.25rem 2rem; max-width: 60rem; margin: 0 auto; }
@media (max-width: 760px) {
  .layout { grid-template-columns: minmax(0, 1fr); gap: 0; }
  nav.menu { border-right: 0; border-bottom: 1px solid var(--line); padding: 1rem 0; }
  nav.menu ol { display: flex; flex-wrap: wrap; gap: .4rem 1rem; }
  nav.menu li { margin: 0; }
  main { padding-top: 1.5rem; }
  h1 { font-size: 1.6rem; }
}
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
`

const SEARCH_JS_HEAD = `
(function () {
  var form = document.querySelector('form.search');
  if (!form) return;
  var box = form.querySelector('input');
  var out = form.querySelector('ul');
  var index = null;
  form.hidden = false;
  function show(q) {
    out.textContent = '';
    if (!index) return;
    var hits = searchPages(index, q).slice(0, 8);
    if (q.trim() && hits.length === 0) {
      var none = document.createElement('li');
      none.textContent = 'Nothing found. Try a shorter word.';
      out.appendChild(none);
    }
    hits.forEach(function (h) {
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.href = h.slug + '.html';
      a.textContent = h.title;
      li.appendChild(a);
      out.appendChild(li);
    });
  }
  box.addEventListener('input', function () {
    if (!index) {
      fetch('search-index.json').then(function (r) { return r.json(); }).then(function (j) { index = j; show(box.value); });
      return;
    }
    show(box.value);
  });
  form.addEventListener('submit', function (e) { e.preventDefault(); });
})();
`

/** The search script: the same searchPages function the tests use, then the small page glue. */
export function searchScript() {
  return `var searchPages = ${searchPages.toString()};\n${SEARCH_JS_HEAD}`
}

function nav(current, pages) {
  const items = NAV_ORDER.filter((slug) => pages.some((p) => p.slug === slug)).map((slug) => {
    const page = pages.find((p) => p.slug === slug)
    const here = slug === current ? ' aria-current="page"' : ''
    return `<li><a href="${fileOf(slug)}"${here}>${escapeHtml(page.title)}</a></li>`
  })
  return `<nav class="menu" aria-label="Guide pages"><ol>${items.join('')}</ol></nav>`
}

/** The page's first paragraph as plain words, cut at a word: what a search engine shows under the title. */
export function describe(parsed) {
  const first = parsed.blocks.find((b) => b.type === 'p' && !b.html.includes(CHECKED_TEXT))
  if (!first) return 'A plain guide for owners of R36S, R36H and Tekko handhelds.'
  const text = first.html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  return text.length <= 155 ? text : `${text.slice(0, 154).replace(/\s+\S*$/, '')}…`
}

export function pageHtml(page, pages) {
  const parsed = parsePage(page.source)
  const body = parsed.blocks
    .map((b) => {
      if (b.type === 'h') return `<h${b.level} id="${b.id}">${b.html}</h${b.level}>`
      if (b.type === 'p') return `<p>${b.html.replace(/\d{4}-\d{2}-\d{2}/g, '<span class="nowrap">$&</span>')}</p>`
      return `<${b.kind}>${b.items.map((i) => `<li>${i}</li>`).join('')}</${b.kind}>`
    })
    .join('\n')
  const title = escapeHtml(SEARCH_TITLES[page.slug] ?? parsed.title)
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${headTags(`${title} · RetroMaxxed guide`, escapeHtml(describe(parsed)), SITE_URL + fileOf(page.slug))}
</head>
<body>
<a class="skip" href="#main">Skip to the page</a>
<header>
<a class="home" href="./">RetroMaxxed</a>
<form class="search" role="search" hidden>
<label>Search the guide <input type="search" name="q" autocomplete="off"></label>
<ul></ul>
</form>
</header>
<div class="layout">
${nav(page.slug, pages)}
<main id="main">
${body}
<p class="feedback">Didn't help, or is something wrong here? <a href="${escapeHtml(feedbackUrl(page.slug))}">Tell us what's missing</a>. You need a free GitHub account.</p>
</main>
</div>
<footer>
<p>Written in plain words for owners. <a href="https://github.com/go2max/retromaxxed/releases/latest">Download the app</a> · <a href="privacy.html">Privacy</a></p>
</footer>
<script src="search.js" defer></script>
</body>
</html>
`
}

/** Builds the site into outDir. Refuses, with every problem listed, when the guide is not sound. */
/** The Help dictionary (data/help/*.json, issue #361) as Markdown: the same words the app shows. Throws when a file is wrong. */
export function helpMarkdown(helpDir = HELP_DIR, options = {}) {
  const showCommunity = options.showCommunity ?? communityShown()
  const files = readdirSync(helpDir)
    .filter((n) => n.endsWith('.json'))
    .sort()
    .map((name) => ({ name, text: readFileSync(resolve(helpDir, name), 'utf8') }))
  const result = readHelpFiles(files)
  if (!result.ok) throw new Error(`The help texts have ${result.problems.length} problem(s):\n${result.problems.join('\n')}`)
  const sections = [...result.entries]
    .filter((e) => showCommunity || e.where !== COMMUNITY_PAGE_ID)
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((e) => {
      const lines = [`## ${e.title}`, '', e.short, '']
      if (e.also.length > 0) lines.push(`Also called: ${e.also.join(', ')}`, '')
      for (const block of e.body) {
        if (block.type === 'p') lines.push(block.text, '')
        else lines.push(...block.items.map((item) => `- ${item}`), '')
      }
      if (e.where) lines.push(`In the app: ${e.where}`, '')
      if (e.tried === 'no') lines.push('Not tried on a real handheld yet.', '')
      return lines.join('\n')
    })
  const checked = `*${CHECKED_TEXT}${new Date().toISOString().slice(0, 10)}. ${NOT_TESTED_TEXT}*`
  return ['# Help', '', 'What the words and buttons in the app mean. These are the same texts as the Help tab in the app.', '', checked, '', ...sections].join('\n')
}

/** The Community tools page is on the site only while its list has an entry (see src/core/community-tools.ts). */
export const COMMUNITY_GUIDE = 'community-tools.md'
export function communityShown(listFile = fileURLToPath(new URL('../data/community-tools.json', import.meta.url))) {
  return communityPageShown(JSON.parse(readFileSync(listFile, 'utf8')))
}

export function buildSite(outDir, guideDir = GUIDE_DIR, options = {}) {
  const showCommunity = options.showCommunity ?? communityShown()
  const names = readdirSync(guideDir).filter((n) => n.endsWith('.md') && (showCommunity || n !== COMMUNITY_GUIDE)).sort()
  const pages = names.map((name) => ({
    name,
    slug: name.replace(/\.md$/, ''),
    source: readFileSync(resolve(guideDir, name), 'utf8').split('\n').filter((line) => showCommunity || !line.includes(`(${COMMUNITY_GUIDE})`)).join('\n')
  }))
  // The help texts go on the site as one more page, from the same files the app reads.
  pages.push({ name: 'help.md', slug: 'help', source: helpMarkdown(HELP_DIR, { showCommunity }) })
  for (const p of pages) p.title = parsePage(p.source).title
  const problems = collectProblems(pages)
  if (problems.length > 0) {
    const text = problems.map((p) => `${p.file}:${p.line}: ${p.message}`).join('\n')
    throw new Error(`The guide has ${problems.length} problem(s):\n${text}`)
  }
  mkdirSync(outDir, { recursive: true })
  for (const p of pages) writeFileSync(resolve(outDir, fileOf(p.slug)), pageHtml(p, pages))
  writeFileSync(resolve(outDir, 'index.html'), homeHtml())
  writeFileSync(resolve(outDir, 'privacy.html'), privacyHtml())
  writeFileSync(resolve(outDir, '404.html'), notFoundHtml())
  writeFileSync(resolve(outDir, 'favicon.svg'), FAVICON)
  copyFileSync(resolve(IMAGES_DIR, 'site-light.png'), resolve(outDir, 'app-light.png'))
  copyFileSync(resolve(IMAGES_DIR, 'site-dark.png'), resolve(outDir, 'app-dark.png'))
  const addresses = [SITE_URL, `${SITE_URL}privacy.html`, ...pages.map((p) => SITE_URL + fileOf(p.slug))]
  const urls = addresses.map((a) => `<url><loc>${a}</loc></url>`).join('\n')
  writeFileSync(resolve(outDir, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`)
  writeFileSync(resolve(outDir, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}sitemap.xml\n`)
  writeFileSync(resolve(outDir, 'style.css'), STYLE.trimStart() + HOME_STYLE)
  writeFileSync(resolve(outDir, 'search.js'), searchScript())
  const index = pages.map((p) => {
    const parsed = parsePage(p.source)
    const text = parsed.blocks
      .map((b) => (b.type === 'list' ? b.items.map((i) => plain(i.replace(/<[^>]+>/g, ''))).join(' ') : plain(b.html.replace(/<[^>]+>/g, ''))))
      .join(' ')
    return { slug: fileOf(p.slug).replace(/\.html$/, ''), title: p.title, headings: parsed.headings.map((h) => h.text), text }
  })
  writeFileSync(resolve(outDir, 'search-index.json'), JSON.stringify(index))
  writeFileSync(resolve(outDir, '.nojekyll'), '')
  return pages.length
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain && process.argv[2] === '--help') {
  // Prints the Help entries as Markdown, for anyone who wants the same texts outside the site.
  try {
    process.stdout.write(helpMarkdown() + '\n')
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }
} else if (isMain) {
  const out = resolve(process.argv[2] ?? '_site')
  try {
    const count = buildSite(out)
    console.log(`Built ${count} pages into ${out}`)
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }
}
