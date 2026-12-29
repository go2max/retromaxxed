/**
 * Button shortcut sheets for each firmware. The data is in data/button-shortcuts/, one file per firmware, and
 * each shortcut names the source it came from. Nothing here reads or changes the card.
 *
 * A sheet is only as good as its firmware. The app cannot yet tell which firmware a card runs (issue #6), so
 * the person picks one. Nothing is guessed.
 */
import arkos4clone from '../../data/button-shortcuts/arkos4clone.json'
import darkosen from '../../data/button-shortcuts/darkosen-r36s.json'
import darkosre from '../../data/button-shortcuts/darkosre.json'

export const SHORTCUT_GROUPS = ['System', 'In game', 'Speed'] as const
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number]

export const SHEET_FORMATS = ['print', 'phone'] as const
export type SheetFormat = (typeof SHEET_FORMATS)[number]

export interface SheetSource {
  id: string
  title: string
  /** Shown as plain text, never as a link. */
  url: string
  /** ISO date (YYYY-MM-DD) the page was read. */
  checked: string
}

export interface SheetShortcut {
  group: ShortcutGroup
  action: string
  /** The keys on a handheld with a Function button, or the only keys when both are the same. */
  keys: string
  /** Set only when the keys differ on a handheld with no Function button. */
  keysWithoutFunction: string | null
  /** The id of a source in the sheet's own list. */
  source: string
}

export interface ButtonSheet {
  id: string
  firmware: string
  forHandhelds: string
  hotkey: string
  /** False until someone has pressed each shortcut on a real handheld. */
  tested: boolean
  sources: SheetSource[]
  shortcuts: SheetShortcut[]
  notes: string[]
}

export interface SheetSummary {
  id: string
  firmware: string
  forHandhelds: string
}

const MAX_SHEETS = 20
const MAX_SHORTCUTS = 60
const MAX_SOURCES = 10
const MAX_NOTES = 10
const MAX_TEXT = 300
const MAX_SHORT = 120
const DATE = /^\d{4}-\d{2}-\d{2}$/
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/

/** Shorter text that is not shown as a sentence: an id, a source name, or a key combination. */
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const clean = value.trim()
  return clean.length > 0 && clean.length <= max && !/[\u0000-\u001f]/.test(clean) ? clean : null
}

function toSource(item: unknown): SheetSource | null {
  if (!item || typeof item !== 'object') return null
  const raw = item as Record<string, unknown>
  const id = text(raw.id, 40)
  const title = text(raw.title, MAX_SHORT)
  const url = text(raw.url, MAX_SHORT)
  const checked = typeof raw.checked === 'string' && DATE.test(raw.checked) ? raw.checked : null
  return id && title && url && checked ? { id, title, url, checked } : null
}

function toShortcut(item: unknown, sourceIds: Set<string>): SheetShortcut | null {
  if (!item || typeof item !== 'object') return null
  const raw = item as Record<string, unknown>
  const group = SHORTCUT_GROUPS.find((g) => g === raw.group)
  const action = text(raw.action, MAX_SHORT)
  const keys = text(raw.keys, MAX_SHORT)
  const source = text(raw.source, 40)
  if (!group || !action || !keys || !source || !sourceIds.has(source)) return null
  const without = raw.keysWithoutFunction === undefined ? null : text(raw.keysWithoutFunction, MAX_SHORT)
  if (raw.keysWithoutFunction !== undefined && without === null) return null
  return { group, action, keys, keysWithoutFunction: without, source }
}

function toSheet(item: unknown): ButtonSheet | null {
  if (!item || typeof item !== 'object') return null
  const raw = item as Record<string, unknown>
  const id = typeof raw.id === 'string' && ID.test(raw.id) ? raw.id : null
  const firmware = text(raw.firmware, MAX_SHORT)
  const forHandhelds = text(raw.forHandhelds, MAX_TEXT)
  const hotkey = text(raw.hotkey, MAX_TEXT)
  if (!id || !firmware || !forHandhelds || !hotkey || typeof raw.tested !== 'boolean') return null
  if (!Array.isArray(raw.sources) || !Array.isArray(raw.shortcuts) || !Array.isArray(raw.notes)) return null

  const sources = raw.sources.slice(0, MAX_SOURCES).map(toSource)
  if (sources.some((s) => s === null)) return null
  const sourceIds = new Set((sources as SheetSource[]).map((s) => s.id))
  const shortcuts: SheetShortcut[] = []
  for (const item of raw.shortcuts.slice(0, MAX_SHORTCUTS)) {
    const shortcut = toShortcut(item, sourceIds)
    if (shortcut) shortcuts.push(shortcut)
  }
  if (shortcuts.length === 0) return null
  const notes = raw.notes.slice(0, MAX_NOTES).map((n) => text(n, MAX_TEXT))
  return {
    id,
    firmware,
    forHandhelds,
    hotkey,
    tested: raw.tested,
    sources: sources as SheetSource[],
    shortcuts,
    notes: notes.filter((n): n is string => n !== null)
  }
}

/** Reads the sheets. A bad entry is skipped, so one damaged file can't take the others down. */
export function readSheets(raw: unknown[]): ButtonSheet[] {
  const sheets: ButtonSheet[] = []
  const seen = new Set<string>()
  for (const item of raw.slice(0, MAX_SHEETS)) {
    const sheet = toSheet(item)
    if (sheet && !seen.has(sheet.id)) {
      seen.add(sheet.id)
      sheets.push(sheet)
    }
  }
  return sheets
}

/** Every sheet the app knows. Built once from the data files. */
export const SHEETS: readonly ButtonSheet[] = readSheets([arkos4clone, darkosre, darkosen])

/** Finds a sheet by its id. Only an exact id from the list matches: never a path. */
export function findSheet(id: unknown, sheets: readonly ButtonSheet[] = SHEETS): ButtonSheet | null {
  if (typeof id !== 'string') return null
  return sheets.find((sheet) => sheet.id === id) ?? null
}

/**
 * What the screen may show for the person's choice. Nothing is shown or saved until a firmware is chosen, and a
 * sheet that was loaded for an earlier choice is never shown for the current one.
 */
export function choiceView(chosen: string | null, loaded: ButtonSheet | null): { preview: ButtonSheet | null; canSave: boolean } {
  const preview = chosen !== null && loaded !== null && loaded.id === chosen ? loaded : null
  return { preview, canSave: preview !== null }
}

export function sheetSummaries(sheets: readonly ButtonSheet[] = SHEETS): SheetSummary[] {
  return sheets.map(({ id, firmware, forHandhelds }) => ({ id, firmware, forHandhelds }))
}

export function sheetFileName(sheet: ButtonSheet, format: SheetFormat): string {
  return `button-shortcuts-${sheet.id}-${format}.html`
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

const BASE_CSS = `
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #1d1d1b; background: #fff; margin: 0; }
  h1 { font-size: 1.9em; margin: 0 0 0.2em; font-weight: 600; }
  h2 { font-size: 1.25em; margin: 0.9em 0 0.3em; font-weight: 600; border-bottom: 1px solid #c9c9c4; padding-bottom: 0.15em; }
  p { margin: 0.2em 0; }
  .muted { color: #5c5c57; }
  .firmware { font-size: 1.35em; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-weight: 600; color: #5c5c57; font-size: 0.85em; border-bottom: 1px solid #c9c9c4; padding: 0.3em 0.4em; }
  td { border-bottom: 1px solid #e3e3de; padding: 0.35em 0.4em; vertical-align: top; overflow-wrap: anywhere; }
  td.keys { font-weight: 600; }
  tr { break-inside: avoid; }
  tr.group th { text-align: left; font-size: 1.1em; color: #1d1d1b; padding-top: 0.7em; border-bottom: 1px solid #c9c9c4; }
  ul { margin: 0.3em 0 0 1.1em; padding: 0; }
  li { margin: 0.15em 0; }
  .notice { border: 1px solid #c9c9c4; padding: 0.4em 0.6em; margin: 0.6em 0; }
  footer { margin-top: 1em; font-size: 0.85em; color: #5c5c57; }
`

const PRINT_CSS = `
  @page { margin: 10mm; }
  body { font-size: 12pt; max-width: 190mm; margin: 0 auto; }
  h1 { font-size: 20pt; }
  h2 { font-size: 14pt; margin: 0.6em 0 0.2em; }
  .firmware { font-size: 14pt; }
  td, th { font-size: 11pt; padding: 0.1em 0.35em; }
  td.keys { white-space: nowrap; }
  table { table-layout: fixed; }
  th:first-child, td:first-child { width: 36%; }
  .notice, footer, .sources, .notes { font-size: 9pt; }
  .notice { padding: 0.2em 0.4em; margin: 0.4em 0; }
`

const PHONE_CSS = `
  body { font-size: 19px; max-width: 640px; margin: 0 auto; padding: 0 12px 24px; line-height: 1.35; }
  table { display: block; }
  thead { display: none; }
  tbody, tr, td { display: block; width: 100%; }
  tr.group { padding: 0.8em 0 0.2em; }
  tr.group th { display: block; }
  tr { border-bottom: 1px solid #c9c9c4; padding: 0.5em 0; }
  td { border: 0; padding: 0.1em 0; }
  td.keys { font-size: 1.2em; }
  td.keys::before { content: attr(data-label) ": "; font-weight: 400; color: #5c5c57; font-size: 0.8em; display: block; }
  td.alt::before { content: attr(data-label) ": "; font-weight: 400; color: #5c5c57; font-size: 0.8em; display: block; }
  td.same { display: none; }
`

function keyCell(label: string, keys: string, extra = ''): string {
  return `<td class="keys${extra}" data-label="${escapeHtml(label)}">${escapeHtml(keys)}</td>`
}

/** One complete HTML page for a sheet. Inline styles only, and no link to anything outside the file. */
export function buildSheetHtml(sheet: ButtonSheet, format: SheetFormat): string {
  const twoKeyColumns = sheet.shortcuts.some((s) => s.keysWithoutFunction !== null)
  const groups = SHORTCUT_GROUPS.filter((group) => sheet.shortcuts.some((s) => s.group === group))
  const head = twoKeyColumns
    ? '<tr><th>Action</th><th>With a Function button</th><th>Without a Function button</th></tr>'
    : '<tr><th>Action</th><th>Keys</th></tr>'
  const columns = twoKeyColumns ? 3 : 2
  const rows = groups
    .map((group) => {
      const body = sheet.shortcuts
        .filter((s) => s.group === group)
        .map((s) => {
          const action = `<td>${escapeHtml(s.action)}</td>`
          if (!twoKeyColumns) return `<tr>${action}${keyCell('Keys', s.keys)}</tr>`
          if (s.keysWithoutFunction === null) {
            // Same keys either way: the phone layout hides this second copy.
            return `<tr>${action}${keyCell('Keys', s.keys)}${keyCell('Keys', s.keys, ' alt same')}</tr>`
          }
          return `<tr>${action}${keyCell('With a Function button', s.keys)}${keyCell('Without a Function button', s.keysWithoutFunction, ' alt')}</tr>`
        })
        .join('')
      return `<tr class="group"><th colspan="${columns}">${escapeHtml(group)}</th></tr>${body}`
    })
    .join('')
  const sections = `<table><thead>${head}</thead><tbody>${rows}</tbody></table>`
  const sources = sheet.sources
    .map((s) => `<li>${escapeHtml(s.title)}, ${escapeHtml(s.url)}, read ${escapeHtml(s.checked)}</li>`)
    .join('')
  const notes = sheet.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')
  const status = sheet.tested
    ? 'The shortcuts have been pressed on a handheld.'
    : 'Not tested on a handheld yet. Each shortcut is taken from the source below.'
  const css = BASE_CSS + (format === 'print' ? PRINT_CSS : PHONE_CSS)
  const viewport = format === 'phone' ? '<meta name="viewport" content="width=device-width, initial-scale=1">' : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${viewport}
<title>Button shortcuts: ${escapeHtml(sheet.firmware)}</title>
<style>${css}</style>
</head>
<body class="${format}">
<h1>Button shortcuts</h1>
<p class="firmware">${escapeHtml(sheet.firmware)}</p>
<p>${escapeHtml(sheet.forHandhelds)}</p>
<p>${escapeHtml(sheet.hotkey)}</p>
<div class="notice">
<p>${escapeHtml(status)}</p>
<p>If you changed your shortcuts, your handheld will differ from this sheet.</p>
</div>
${sections}
${notes ? `<ul class="notes">${notes}</ul>` : ''}
<h2>Sources</h2>
<ul class="sources">${sources}</ul>
<footer>Made with RK3326 Studio.</footer>
</body>
</html>
`
}
