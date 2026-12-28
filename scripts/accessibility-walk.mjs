// Accessibility walk of the built app with the sample card (see docs/maintainers/accessibility-checklist.md).
// Checks control names, heading order, Tab order and focus rings, Escape/Back and focus return, status text,
// and fit at 640px and at 200% text. Prints one JSON line per finding; exits 0 either way, so read the list.
// Usage: npm run build && node scripts/accessibility-walk.mjs [outDir]   (on Linux without a display: xvfb-run -a ...)
// ONLY=<text> limits the tool walk to tools whose name contains the text.
import { _electron as electron } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const repo = resolve('.')
const out = resolve(process.argv[2] ?? join(tmpdir(), 'rk3326-a11y'))
mkdirSync(out, { recursive: true })
const findings = []
const add = (screen, problem, detail = '') => findings.push({ screen, problem, detail: String(detail).slice(0, 200) })
const noSandbox = process.getuid?.() === 0 ? ['--no-sandbox'] : []  // root in a container needs this
const app = await electron.launch({ args: [...noSandbox, '--force-device-scale-factor=1', `--user-data-dir=${join(out, 'ud-' + Date.now())}`, '.'], cwd: repo, env: { ...process.env, TMPDIR: out } })
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(e.message))
await page.setViewportSize({ width: 1080, height: 900 })
await page.getByRole('button', { name: 'Try a sample card' }).click()
await page.getByRole('tab', { name: 'Overview', selected: true }).waitFor()

const INTERACTIVE = 'button|link|textbox|searchbox|combobox|checkbox|radio|tab|switch|slider|spinbutton|listbox|option|menuitem|img|table|grid'
/** Names check on the whole window via the accessibility tree. */
async function checkNames(screen) {
  const snap = await page.locator('body').ariaSnapshot()
  for (const line of snap.split('\n')) {
    const m = line.match(new RegExp(`^\\s*- (${INTERACTIVE})(?![^"\\n]*")(\\s|:|$)`))
    if (m && !/"/.test(line)) add(screen, 'control without a name', line.trim())
  }
  // Heading order: one h1, then never skip a level going down.
  let last = 0
  for (const m of snap.matchAll(/- heading "[^"]*" \[level=(\d)\]/g)) {
    const level = Number(m[1])
    if (last && level > last + 1) add(screen, 'heading skips a level', `h${last} then h${level}: ${m[0].slice(0, 70)}`)
    last = level
  }
}
/** Tab through the page: names, visible focus, traps, reading order not checked by eye. */
async function tabSweep(screen, presses = 140) {
  await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur())
  const seen = []
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press('Tab')
    const info = await page.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const cs = getComputedStyle(el)
      const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none'
      const name = el.getAttribute('aria-label') || el.getAttribute('title') || (el.labels?.[0]?.textContent) || el.textContent || ''
      const r = el.getBoundingClientRect()
      return { tag: el.tagName, role: el.getAttribute('role') || el.tagName.toLowerCase(), name: name.trim().slice(0, 60), ring, inView: r.width > 0 && r.height > 0 }
    })
    if (!info) continue
    const key = `${info.role}:${info.name}`
    if (!info.name) add(screen, 'focused control has no name', info.role)
    if (!info.ring) add(screen, 'no visible focus ring', `${info.role} "${info.name}"`)
    seen.push(key)
  }
  const unique = new Set(seen)
  add(screen, `tab sweep reached ${unique.size} stops`, '')
  // Trap: a long run where only 1–2 distinct stops repeat.
  if (seen.length > 40 && new Set(seen.slice(-40)).size <= 2) add(screen, 'possible keyboard trap', seen.slice(-3).join(' | '))
}
/** Status words in text must be in a live region or status/alert role. */
async function checkStatus(screen) {
  const hits = await page.evaluate(() => {
    const words = /\b(saved|done|copied|finished|stopped|couldn'?t|could not|failed|error|that didn'?t work|removed|restored|complete)\b/i
    return [...document.querySelectorAll('p, span, div, output')]
      .filter((el) => el.children.length === 0 && words.test(el.textContent || '') && (el.textContent || '').length < 160)
      .filter((el) => !el.closest('[role=status],[role=alert],[aria-live],[role=log]'))
      .slice(0, 6).map((el) => (el.textContent || '').trim().slice(0, 80))
  })
  for (const h of hits) add(screen, 'status or error text not announced', h)
}
/** Fit at the given viewport: nothing cut off, no sideways scroll. */
async function checkFit(screen, label) {
  const r = await page.evaluate(() => {
    const sideways = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    const cut = [...document.querySelectorAll('button, label, a, h1, h2, h3, p, td, th')]
      .filter((el) => el.offsetParent && el.clientWidth > 2 && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflowX !== 'visible')
      .slice(0, 5).map((el) => `${(el.textContent || '').trim().slice(0, 40)} [${el.tagName} sw=${el.scrollWidth} cw=${el.clientWidth} ov=${getComputedStyle(el).overflowX}]`)
    return { sideways, cut }
  })
  if (r.sideways) add(screen, `sideways scroll at ${label}`)
  for (const c of r.cut) add(screen, `text cut off at ${label}`, c)
}
const screenName = async () => (await page.getByRole('tab', { selected: true }).textContent().catch(() => '')) || '?'

// Walk every tab.
const tabs = await page.getByRole('tab').allTextContents()
for (const tab of tabs) {
  await page.getByRole('tab', { name: tab, exact: true }).click()
  await page.waitForTimeout(250)
  const screen = `tab:${tab}`
  await checkNames(screen)
  await checkStatus(screen)
  await tabSweep(screen)
  await checkFit(screen, '1080px')
}
// Every tool: open with the keyboard, check, Escape back.
await page.getByRole('tab', { name: 'Tools', exact: true }).click()
const openerCount = await page.getByRole('button', { name: /^Open / }).count()
console.log(JSON.stringify({ tools: openerCount }))
for (let i = 0; i < openerCount; i++) {
  const opener = page.getByRole('button', { name: /^Open / }).nth(i)
  const label = (await opener.getAttribute('aria-label')) || (await opener.textContent()) || ''
  const screen = `tool:${label.trim()}`
  if (process.env.ONLY && !screen.includes(process.env.ONLY)) continue
  await opener.focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  await checkNames(screen)
  await checkStatus(screen)
  await tabSweep(screen, 90)
  await checkFit(screen, '1080px')
  await page.setViewportSize({ width: 640, height: 900 })
  await page.waitForTimeout(150)
  await checkFit(screen, '640px')
  await page.setViewportSize({ width: 1080, height: 900 })
  // Escape should leave the tool and return focus to its opener.
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  const back = await page.getByRole('button', { name: /^Open /, exact: false }).count()
  const focusedName = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.trim() || '')
  if (!(await page.getByRole('button', { name: /^Open / }).count())) add(screen, 'Escape did not leave the tool', await page.evaluate(() => { const a = document.activeElement; return (a?.tagName + ' ' + (a?.className || '') + ' ' + (a?.textContent || '').slice(0, 40) + ' | ' + (document.querySelector('.tool-title')?.textContent || 'no title')) }))
  else if (!focusedName.includes(label.replace(/^Open /, '').trim())) add(screen, 'focus not returned to opener after Escape', `now on "${focusedName.slice(0, 40)}"`)
  void back
  // Back to the list if Escape did not leave the tool.
  if (await page.getByRole('button', { name: /^Open /, exact: false }).count() === 0) {
    const b = page.getByRole('button', { name: /all tools|back/i }).first()
    if (await b.count()) await b.click()
  }
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
}
// Viewport pass on the top screens at 640px and at 200% text (zoom 2 on a 1080px window).
for (const tab of tabs) {
  await page.getByRole('tab', { name: tab, exact: true }).click()
  await page.setViewportSize({ width: 640, height: 900 })
  await checkFit(`tab:${tab}`, '640px')
}
await page.setViewportSize({ width: 1080, height: 900 })
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(2))
await page.waitForTimeout(400)
for (const tab of tabs) {
  await page.getByRole('tab', { name: tab, exact: true }).click()
  await checkFit(`tab:${tab}`, '200% text')
}
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1))
for (const f of findings) console.log(JSON.stringify(f))
console.log(JSON.stringify({ pageErrors }))
await app.close()
