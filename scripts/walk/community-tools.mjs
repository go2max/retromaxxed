// Presses the Community tools page in the running app, through the window only, on the sample card.
// It makes its own temporary list (one made-up entry), builds the app with it, runs the press, and puts the
// real data/community-tools.json back at the end, even when a step fails. The download is a made-up file served
// by a stand-in for the network inside the main process. Nothing is sent anywhere, and no real card is used.
//
// Usage (from the worktree): node scripts/walk/community-tools.mjs <work folder>
// The work folder must be a short path. HOME, XDG_CONFIG_HOME, TMPDIR and the user data folder are made inside it.
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIST = join(ROOT, 'data', 'community-tools.json')
const work = resolve(process.argv[2] ?? '')
if (!process.argv[2]) {
  console.error('Give a work folder, for example: node scripts/walk/community-tools.mjs /tmp/…/z/ct')
  process.exit(2)
}
const HOME = join(work, 'h')
const XDG = join(work, 'x')
const TMP = join(work, 't')
const UD = join(work, 'ud')
for (const d of [HOME, XDG, TMP, UD]) mkdirSync(d, { recursive: true })

const BODY = Buffer.from('#!/bin/bash\n# made-up tool for the press walk\necho "made up"\n')
const BAD = Buffer.from(BODY)
BAD[BAD.length - 3] = 0x58
const COMMIT = 'fedcba9876543210fedcba9876543210fedcba98'
const FILE = 'made-up-tool.sh'
const URL_ = `https://raw.githubusercontent.com/example/made-up/${COMMIT}/${FILE}`
const sha = (b) => createHash('sha256').update(b).digest('hex')
const entry = (version, body) => ({
  id: 'made-up-tool',
  name: 'Made-up tool (walk only)',
  what: 'A made-up script that only the press walk uses.',
  author: 'Walk test',
  licence: 'MIT',
  source: 'https://example.com/made-up-tool',
  version,
  download: URL_,
  bytes: body.length,
  sha256: sha(body),
  systems: ['arkos'],
  files: [FILE],
  changes: 'Nothing beyond the file.',
  removal: 'Press Remove it on this page.',
  checks: [{ by: 'walk test', when: '2026-12-31', what: 'made up for the press walk' }],
  realHandheld: 'not-tried'
})

const original = readFileSync(LIST, 'utf8')
const lines = []
let faults = 0
const check = (name, ok, detail = '') => {
  if (!ok) faults++
  lines.push(`${ok ? 'pass' : 'FAULT'}  ${name}${detail ? ` (${detail})` : ''}`)
  console.log(lines[lines.length - 1])
}

function findUnder(dir, pred, depth = 6) {
  if (depth < 0 || !existsSync(dir)) return null
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory() && pred(p, e.name)) return p
    if (e.isDirectory()) {
      const hit = findUnder(p, pred, depth - 1)
      if (hit) return hit
    }
  }
  return null
}
const sampleTools = () => {
  const sample = findUnder(TMP, (_, n) => n.startsWith('rk3326-studio-sample-'))
  return sample ? join(sample, 'EASYROMS', 'tools') : null
}
// The record sits in the sample card's backup folder (removed when the app quits), so look while the app runs.
const recordFile = () => {
  const stack = [TMP]
  while (stack.length) {
    const dir = stack.pop()
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isFile() && e.name === 'community-tools.json') return p
      if (e.isDirectory()) stack.push(p)
    }
  }
  return null
}
const onCard = () => {
  const t = sampleTools()
  return t && existsSync(join(t, FILE)) ? readFileSync(join(t, FILE)) : null
}

let app = null
let shown = null
async function main() {
  // 1. The temporary list, one made-up entry.
  writeFileSync(LIST, JSON.stringify({ format: 1, tools: [entry('1.0.0', BODY)] }, null, 2) + '\n')
  execFileSync(join(ROOT, 'node_modules', '.bin', 'electron-vite'), ['build'], { cwd: ROOT, stdio: 'ignore' })

  const env = { ...process.env, HOME, XDG_CONFIG_HOME: XDG, TMPDIR: TMP }
  app = await electron.launch({ args: ['--no-sandbox', `--user-data-dir=${UD}`, '.'], cwd: ROOT, env })
  const page = await app.firstWindow()
  shown = page
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1080, height: 900 })
  // The stand-in network: the made-up file, or a wrong copy of it when the walk asks for that.
  await app.evaluate(
    ({ net }, cfg) => {
      globalThis.__walk = cfg
      net.fetch = async (url) => {
        const c = globalThis.__walk
        if (url !== c.url) return new Response('', { status: 404 })
        const body = Buffer.from(c.mode === 'wrong' ? c.bad : c.good, 'base64')
        return new Response(new Uint8Array(body), { status: 200, headers: { 'content-length': String(body.length) } })
      }
    },
    { url: URL_, good: BODY.toString('base64'), bad: BAD.toString('base64'), mode: 'good' }
  )
  // The tool stays open when the Tools tab comes back; open it only when it is not.
  const openTool = async () => {
    if (!(await tool.isVisible())) await page.getByRole('button', { name: /Community tools/ }).first().click()
    await tool.waitFor()
  }
  const setMode = (mode) => app.evaluate((_, m) => void (globalThis.__walk.mode = m), mode)

  await page.waitForTimeout(1500)
  const first = page.getByRole('button', { name: /Do it for me/ })
  if (await first.count()) await first.first().click()
  await page.getByRole('button', { name: 'Try a sample card' }).click()
  await page.getByRole('tab', { name: 'Overview' }).waitFor()
  await page.waitForTimeout(800)
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await page.getByRole('button', { name: /Community tools/ }).first().click()
  const tool = page.getByRole('region', { name: 'Made-up tool (walk only)' })
  await tool.waitFor()
  check('the page lists the made-up entry', (await tool.count()) === 1)
  check('the sample card has no copy yet', onCard() === null)

  // Check: the download is shown in full before anything is copied.
  await tool.getByRole('button', { name: 'Check the download' }).click()
  const text = tool.locator('pre.ct-text').first()
  await text.waitFor()
  check('the full script is shown before copying', (await text.innerText()).includes('made-up tool for the press walk'))
  check('nothing is copied by checking', onCard() === null)

  // Copy: tick the system warning, copy, look at the file on the card.
  await tool.getByLabel(/I know this card runs/).check()
  await tool.getByRole('button', { name: 'Yes, copy it to the card' }).click()
  await page.getByText(/is in the tools folder/).waitFor()
  check('the file is on the card, same bytes', onCard() !== null && onCard().equals(BODY))

  // Undo in History: the file goes away again.
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  await page.getByRole('button', { name: 'Undo' }).first().click()
  await page.getByRole('button', { name: 'Put back' }).click()
  await page.waitForTimeout(1200)
  check('Undo in History takes the copy back', onCard() === null)

  // Copy again from the page.
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await openTool()
  await tool.getByRole('button', { name: 'Check the download' }).click()
  await tool.getByLabel(/I know this card runs/).check()
  await tool.getByRole('button', { name: 'Yes, copy it to the card' }).click()
  await page.getByText(/is in the tools folder/).waitFor()
  check('copied again after Undo', onCard() !== null && onCard().equals(BODY))

  // Update: the copy on the card is an older version made by this app (set up in the record), and the list has a newer one.
  const older = Buffer.from('#!/bin/bash\n# older made-up tool\n')
  const rec = recordFile()
  const saved = JSON.parse(readFileSync(rec, 'utf8'))
  writeFileSync(join(sampleTools(), FILE), older)
  saved.installed = saved.installed.map((i) => (i.id === 'made-up-tool' ? { ...i, version: '0.9.0', sha256: sha(older), bytes: older.length } : i))
  writeFileSync(rec, JSON.stringify(saved, null, 2))
  // The list still says 1.0.0 (built above); the record now says 0.9.0, so the list has a newer version.
  await page.getByRole('tab', { name: 'Overview', exact: true }).click()
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await openTool()
  await tool.getByRole('button', { name: 'Check for a newer version' }).click()
  await tool.getByLabel(/I know this card runs/).check()
  await tool.getByRole('button', { name: 'Yes, copy it to the card' }).click()
  await page.getByText(/is in the tools folder/).waitFor()
  check('Update writes the newer version', onCard() !== null && onCard().equals(BODY))

  // Change the file by hand: Remove is refused, nothing is moved.
  writeFileSync(join(sampleTools(), FILE), Buffer.concat([BODY, Buffer.from('# edited by hand\n')]))
  await tool.getByRole('button', { name: 'Remove it' }).click()
  await page.getByText(/changed since|has changed/).first().waitFor()
  check('Remove is refused after a hand change', onCard() !== null && onCard().length > BODY.length)

  // Put it back, then Remove: the file is moved out of the folder.
  writeFileSync(join(sampleTools(), FILE), BODY)
  await tool.getByRole('button', { name: 'Remove it' }).click()
  await page.getByText(/is moved out of the tools folder/).waitFor()
  check('Remove moves the file out of the folder', onCard() === null)

  // A wrong checksum: refused, nothing copied.
  await setMode('wrong')
  await tool.getByRole('button', { name: 'Check the download' }).click()
  await page.getByText(/checksum doesn't match/).waitFor()
  check('a wrong checksum is refused and nothing is copied', onCard() === null)
  await setMode('good')

  // Cancel: "Not now" leaves the card alone.
  await tool.getByRole('button', { name: 'Check the download' }).click()
  await tool.locator('pre.ct-text').first().waitFor()
  await tool.getByRole('button', { name: 'Not now' }).click()
  check('Not now copies nothing', onCard() === null && (await tool.getByRole('button', { name: 'Yes, copy it to the card' }).count()) === 0)

  check('no page errors', errors.length === 0, errors.join('; ').slice(0, 200))
}

try {
  await main()
} catch (error) {
  faults++
  console.log(`FAULT  the walk stopped: ${String(error).split('\n')[0]}`)
  if (shown) {
    await shown.screenshot({ path: join(work, 'stopped.png') }).catch(() => undefined)
    console.log('screen text at the stop:', ((await shown.locator('body').innerText().catch(() => '')) || '').slice(0, 1200).replace(/\n+/g, ' | '))
  }
} finally {
  if (app) await app.close().catch(() => undefined)
  writeFileSync(LIST, original)
  const after = readFileSync(LIST, 'utf8') === original
  console.log(after ? 'the real list is back' : 'FAULT  the real list could not be put back')
  try {
    execFileSync(join(ROOT, 'node_modules', '.bin', 'electron-vite'), ['build'], { cwd: ROOT, stdio: 'ignore' })
  } catch {
    console.log('note: rebuild after restoring the list failed')
  }
  if (!after) faults++
}
console.log(faults === 0 ? 'all presses pass' : `${faults} fault(s)`)
process.exit(faults === 0 ? 0 : 1)
