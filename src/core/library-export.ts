import { randomBytes } from 'node:crypto'
import { open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { consoleName } from './consoles'
import { listGamesIn, stripExtension } from './listing'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/*
 * Game list export (issue #60). Reads the card and builds one CSV or one HTML file. Nothing here writes to the card.
 * The builders are pure text functions so they can be tested on their own.
 */

/** A game list bigger than this is treated as broken. Same limit as the game list reader. */
const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
/** Text read from a card is cut to this many characters, so one odd entry can't fill the file. */
const MAX_TEXT = 300
const NO_PARTITION_NOTE = 'No readable games partition was found. On a two-card handheld, games may be on the other card.'
const UNREADABLE_PARTITION_NOTE = "The games partition couldn't be read."

export interface ExportRow {
  title: string
  console: string
  /** The console's folder name on the card, such as "gba". */
  folder: string
  genre: string
  year: string
  /** Between 0 and 1, as the game list writes it. Empty when there is none. */
  rating: string
  fileName: string
}

export interface ExportConsole {
  folder: string
  name: string
  games: number
}

export interface ExportData {
  rows: ExportRow[]
  consoles: ExportConsole[]
  /** Plain sentences about anything that couldn't be read. Each appears once. */
  warnings: string[]
}

interface ListMeta {
  genre: string
  year: string
  rating: string
}

/** Lists every game on the card with its details from gamelist.xml. Only reads. */
export async function readExportRows(
  drive: Drive,
  onProgress: (done: number, total: number) => void = () => {}
): Promise<ExportData> {
  const warnings = new Set<string>()
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { rows: [], consoles: [], warnings: [NO_PARTITION_NOTE] }

  const rows: ExportRow[] = []
  const found = new Map<string, { name: string; games: number }>()
  for (const partition of partitions) {
    const root = partition.mountPath!
    let listing
    try {
      listing = await listGamesIn(root, { titles: true })
    } catch {
      warnings.add(UNREADABLE_PARTITION_NOTE)
      continue
    }
    for (const note of listing.notes) warnings.add(note)

    const metas = new Map<string, Map<string, ListMeta> | null | undefined>()
    let done = 0
    onProgress(done, listing.games.length)
    for (const game of listing.games) {
      const folder = game.consoleFolder
      if (!metas.has(folder)) {
        const read = await readListMeta(join(root, folder))
        if (read === null) warnings.add(`The game list for ${consoleName(folder)} couldn't be read, so file names are shown.`)
        metas.set(folder, read)
      }
      const meta = metas.get(folder)
      // Game ids are "<folder>/<path inside the folder>". The game list keys are lower case.
      const key = game.id.slice(folder.length + 1).toLowerCase()
      const details = meta?.get(key)
      const title = cleanText(game.title) || stripExtension(game.fileName)
      rows.push({
        title: title || game.fileName,
        console: cleanText(game.consoleName),
        folder,
        genre: details?.genre ?? '',
        year: details?.year ?? '',
        rating: details?.rating ?? '',
        fileName: cleanText(game.fileName)
      })
      const entry = found.get(folder) ?? { name: cleanText(game.consoleName), games: 0 }
      entry.games++
      found.set(folder, entry)
      done++
      if (done % 50 === 0) onProgress(done, listing.games.length)
    }
    onProgress(listing.games.length, listing.games.length)
  }

  rows.sort(compareRows)
  const consoles = [...found.entries()]
    .map(([folder, value]) => ({ folder, name: value.name, games: value.games }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return { rows, consoles, warnings: [...warnings] }
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

function compareRows(a: ExportRow, b: ExportRow): number {
  return collator.compare(a.console, b.console) || collator.compare(a.title, b.title) || collator.compare(a.fileName, b.fileName)
}

/**
 * Reads the root gamelist.xml of one console folder. Returns undefined when there is none, null when it
 * is broken, and a map from lower-case path to details otherwise. The first entry for a path wins.
 */
async function readListMeta(consoleDir: string): Promise<Map<string, ListMeta> | null | undefined> {
  const names = await readdir(consoleDir, { withFileTypes: true }).catch(() => null)
  if (!names) return undefined
  const entry = names.find((e) => e.name.toLowerCase() === 'gamelist.xml' && e.isFile())
  if (!entry) return undefined
  const path = join(consoleDir, entry.name)
  const info = await stat(path).catch(() => null)
  if (!info || info.size > MAX_GAMELIST_BYTES) return null
  const text = await readFile(path, 'utf8').catch(() => null)
  if (text === null || /<!ENTITY/i.test(text)) return null
  let parsed: unknown
  try {
    parsed = listParser.parse(text)
  } catch {
    return null
  }
  const root = asRecord(parsed)
  const list = asRecord(root?.gameList ?? root?.gamelist)
  if (!list) return null
  const out = new Map<string, ListMeta>()
  for (const item of toArray(list.game)) {
    const game = asRecord(item)
    if (!game) continue
    const key = listKey(textOf(game.path))
    if (key === null || out.has(key)) continue
    out.set(key, {
      genre: cleanText(textOf(game.genre)),
      year: yearOf(textOf(game.releasedate)),
      rating: ratingOf(textOf(game.rating))
    })
  }
  return out
}

const listParser = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: true,
  processEntities: true,
  htmlEntities: false
})

/** Turns a game list path into a lower-case key the same way the game list reader does. */
function listKey(raw: string): string | null {
  const r = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!r || r.startsWith('/') || /^[a-z]:/i.test(r)) return null
  const normal = posix.normalize(r)
  if (normal === '.' || normal === '..' || normal.startsWith('../') || normal.startsWith('/')) return null
  return normal.toLowerCase()
}

function textOf(value: unknown): string {
  if (Array.isArray(value)) return textOf(value[0])
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** The year from a game list date such as 19950101T000000, or from a bare year. Empty when it isn't one. */
function yearOf(value: string): string {
  const m = /^\s*(\d{4})/.exec(value)
  return m ? m[1]! : ''
}

/** A rating from 0 to 1, rounded to two places. Empty when it isn't a number in that range. */
function ratingOf(value: string): string {
  const n = Number.parseFloat(value)
  if (!Number.isFinite(n) || n < 0 || n > 1) return ''
  return String(Math.round(n * 100) / 100)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function toArray(value: unknown): unknown[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

/**
 * Plain single-line text from a card: control characters become spaces, runs of spaces collapse, and the
 * result is cut to a fixed length. Text is never parsed as markup anywhere in this file.
 */
export function cleanText(value: string, max = MAX_TEXT): string {
  const flat = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = [...flat]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : flat
}

const CSV_HEADERS = ['Title', 'Console', 'Folder', 'Genre', 'Year', 'Rating (0 to 1)', 'File name']

/** Spreadsheets run a cell that starts with = + - or @ as a formula, so those get a quote mark in front. */
const FORMULA_START = /^[\s\u200b\ufeff]*[=+\-@]/

/** One CSV cell: formula-safe, quoted when it has a comma, a quote mark or a line break. */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** The whole CSV file as text: a byte order mark, then CRLF line endings. Encode it as UTF-8. */
export function buildCsv(rows: ExportRow[]): string {
  const lines = [CSV_HEADERS, ...rows.map((r) => [r.title, r.console, r.folder, r.genre, r.year, r.rating, r.fileName])]
  return `\uFEFF${lines.map((cells) => cells.map(csvCell).join(',')).join('\r\n')}\r\n`
}

/** Escapes text for HTML content and attribute values. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

/**
 * Makes JSON safe inside a <script> element: "<", ">", "&" and the two line separators become escapes,
 * so no title can close the element or start a comment.
 */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/**
 * The HTML page as text. One file: its style and script are inline and allowed by a nonce, and it makes no
 * requests. `madeText` is a plain date for the page header; it must not contain a computer path.
 */
export function buildHtml(data: ExportData, madeText: string, nonce: string): string {
  const payload = {
    rows: data.rows.map((r) => [r.title, r.console, r.folder, r.genre, r.year, r.rating, r.fileName]),
    consoles: data.consoles.map((c) => [c.folder, c.name, c.games]),
    warnings: data.warnings
  }
  const options = data.consoles
    .map((c) => `<option value="${escapeHtml(c.folder)}">${escapeHtml(c.name)} (${c.games.toLocaleString('en')})</option>`)
    .join('')
  const warnings = data.warnings.length
    ? `<section class="warnings" aria-label="Warnings"><h2>Some things couldn't be read</h2><ul>${data.warnings
        .map((w) => `<li>${escapeHtml(w)}</li>`)
        .join('')}</ul></section>`
    : ''
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "img-src 'none'",
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ')
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Game list</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>Game list</h1>
<p class="muted">${escapeHtml(madeText)}. ${data.rows.length.toLocaleString('en')} games on ${data.consoles.length} consoles. This page works offline.</p>
${warnings}
<noscript><p class="callout">This list needs JavaScript to search and filter. Nothing on this page uses the internet.</p></noscript>
<div class="controls" role="search">
<div class="field grow">
<label for="q">Search titles, genres and file names</label>
<input id="q" type="search" autocomplete="off" spellcheck="false">
</div>
<div class="field">
<label for="console">Console</label>
<select id="console"><option value="">All consoles</option>${options}</select>
</div>
</div>
<p id="count" class="muted" aria-live="polite"></p>
<div class="table-wrap">
<table>
<caption class="sr-only">Games</caption>
<thead><tr><th scope="col">Title</th><th scope="col">Console</th><th scope="col">Genre</th><th scope="col">Year</th><th scope="col">Rating</th><th scope="col">File name</th></tr></thead>
<tbody id="rows"></tbody>
</table>
</div>
<p><button type="button" id="more" class="outline" hidden></button></p>
</main>
<script type="application/json" id="data">${jsonForScript(payload)}</script>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`
}

const STYLE = `
:root {
  color-scheme: light dark;
  --bg: light-dark(#ffffff, #17181a);
  --text: light-dark(#1a1b1e, #ececee);
  --muted: light-dark(#65686f, #a0a3aa);
  --line: light-dark(#e7e8ea, #2e3034);
  --hover: light-dark(#f3f4f5, #222428);
  --accent: light-dark(#12734f, #4cc38a);
  --focus: light-dark(rgba(18, 115, 79, 0.28), rgba(76, 195, 138, 0.32));
  font: 14px/1.5 system-ui, "Hiragino Sans", "Yu Gothic", "Meiryo", "Noto Sans JP", sans-serif;
  background: var(--bg);
  color: var(--text);
}
* { box-sizing: border-box; }
body { margin: 0; }
main { max-width: 1100px; margin: 0 auto; padding: 2rem 1.5rem; }
h1 { font-size: 22px; font-weight: 600; margin: 0 0 0.25rem; }
h2 { font-size: 14px; font-weight: 600; margin: 0 0 0.25rem; }
p { margin: 0 0 1rem; }
.muted { color: var(--muted); }
.callout { border-left: 2px solid var(--accent); padding-left: 0.75rem; }
.warnings { border-left: 2px solid var(--muted); padding-left: 0.75rem; margin-bottom: 1rem; }
.warnings ul { margin: 0; padding-left: 1.1rem; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.controls { display: flex; flex-wrap: wrap; gap: 0.75rem 1rem; align-items: flex-end; margin-bottom: 0.75rem; }
.field { display: grid; gap: 0.25rem; min-width: 0; }
.field.grow { flex: 1 1 260px; }
label { color: var(--muted); font-size: 12px; }
input, select, button { font: inherit; color: inherit; }
input, select {
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 0.4rem 0.6rem;
  min-width: 0;
}
select { max-width: 100%; }
button {
  background: none;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 0.4rem 0.75rem;
  cursor: pointer;
}
button:hover { background: var(--hover); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
input:focus-visible, select:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--focus); border-color: var(--accent); }
.table-wrap { overflow-x: auto; border-top: 1px solid var(--line); }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; vertical-align: top; padding: 0.45rem 0.6rem; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
th { font-size: 12px; font-weight: 600; color: var(--muted); position: sticky; top: 0; background: var(--bg); }
@media (max-width: 640px) {
  main { padding: 1rem; }
  .field { width: 100%; }
  .field select { width: 100%; }
  th, td { padding: 0.4rem 0.4rem; font-size: 13px; }
}
`

const SCRIPT = `
(function () {
  'use strict';
  var PAGE = 300;
  var data = JSON.parse(document.getElementById('data').textContent);
  var input = document.getElementById('q');
  var select = document.getElementById('console');
  var body = document.getElementById('rows');
  var count = document.getElementById('count');
  var more = document.getElementById('more');
  function fold(text) {
    return String(text).normalize('NFKD').replace(/\\p{M}/gu, '').toLowerCase();
  }
  var rows = data.rows.map(function (cells) {
    return { cells: cells, text: fold([cells[0], cells[1], cells[3], cells[4], cells[6]].join('\\n')) };
  });
  var shown = PAGE;
  var matches = [];
  function filter() {
    var terms = fold(input.value).trim().split(/\\s+/).filter(Boolean);
    var folder = select.value;
    matches = rows.filter(function (row) {
      if (folder && row.cells[2] !== folder) return false;
      for (var i = 0; i < terms.length; i++) if (row.text.indexOf(terms[i]) === -1) return false;
      return true;
    });
    shown = PAGE;
    render();
  }
  function render() {
    var part = matches.slice(0, shown);
    var fragment = document.createDocumentFragment();
    part.forEach(function (row) {
      var tr = document.createElement('tr');
      [0, 1, 3, 4, 5, 6].forEach(function (index, column) {
        var td = document.createElement('td');
        if (column === 0) td.setAttribute('scope', 'row');
        td.textContent = row.cells[index];
        tr.appendChild(td);
      });
      fragment.appendChild(tr);
    });
    body.replaceChildren(fragment);
    if (matches.length === 0) {
      count.textContent = rows.length === 0 ? 'No games were found.' : 'No games match.';
    } else if (matches.length === rows.length) {
      count.textContent = rows.length.toLocaleString() + ' games';
    } else {
      count.textContent = 'Showing ' + matches.length.toLocaleString() + ' of ' + rows.length.toLocaleString() + ' games';
    }
    var left = matches.length - part.length;
    more.hidden = left <= 0;
    more.textContent = 'Show ' + Math.min(PAGE, left).toLocaleString() + ' more (' + left.toLocaleString() + ' left)';
  }
  input.addEventListener('input', filter);
  select.addEventListener('change', filter);
  more.addEventListener('click', function () {
    shown += PAGE;
    render();
  });
  filter();
})();
`

/** Refuses a save location on the card. Anything inside a card partition counts. */
export function isOnCard(target: string, drive: Drive): boolean {
  const full = resolve(target)
  return drive.partitions.some((p) => p.mountPath !== null && isInside(full, resolve(p.mountPath)))
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  if (rel === '') return true
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

/**
 * Writes a new file: first to a temporary file beside the chosen one, then renamed over it, so a failed
 * write never leaves a half-written list behind. Throws on failure; the temporary file is removed.
 */
export async function writeExportFile(target: string, bytes: Buffer): Promise<void> {
  const temp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
  const handle = await open(temp, 'wx')
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    await unlink(temp).catch(() => {})
    throw error
  }
  await handle.close()
  try {
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}
