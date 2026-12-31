// The Mac copy's update rules and the swap, with fake bundles in a temp folder. Runs on any system. The real Mac run is
// scripts/check-mac-update.mjs (a step in .github/workflows/mac-disk.yml).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseVersion, type Version } from '../src/core/app-update'
import type { Transport } from '../src/core/system-download'
import {
  bundleOf,
  checkBundle,
  findSingleApp,
  hardwareArch,
  intelOnAppleChip,
  isInApplications,
  isTranslocated,
  linksStayInside,
  MAC_BUNDLE_ID,
  macZipName,
  parseLatestMac,
  pickMacZip,
  placeProblem,
  planMacUpdate,
  previousName,
  removePreviousAfterStart,
  MacTools,
  stageUpdateZip,
  stagingName,
  swapBundles,
  leftoverStagings,
  stagingName
} from '../src/core/mac-update'

const v = (text: string): Version => {
  const parsed = parseVersion(text)
  if (!parsed) throw new Error(`bad test version ${text}`)
  return parsed
}

describe('where the copy is', () => {
  it('finds the .app from the executable path', () => {
    expect(bundleOf('/Applications/RetroMaxxed.app/Contents/MacOS/RetroMaxxed')).toBe('/Applications/RetroMaxxed.app')
    expect(bundleOf('/Users/me/Downloads/RetroMaxxed 2.app/Contents/MacOS/RetroMaxxed')).toBe('/Users/me/Downloads/RetroMaxxed 2.app')
    expect(bundleOf('/home/me/RetroMaxxed')).toBeNull()
  })

  it('sees a translocated path', () => {
    const path = '/private/var/folders/x/AppTranslocation/ABC/d/RetroMaxxed.app'
    expect(isTranslocated(path)).toBe(true)
    expect(placeProblem(path)).toBe('translocated')
  })

  it('says a copy outside Applications is outside, and a copy in Applications is fine', () => {
    expect(isInApplications('/Applications/RetroMaxxed.app')).toBe(true)
    expect(isInApplications('/Users/me/Applications/RetroMaxxed.app')).toBe(true)
    expect(placeProblem('/Applications/RetroMaxxed.app')).toBeNull()
    // The owner's case: two copies in Downloads, neither in Applications.
    expect(placeProblem('/Users/me/Downloads/RetroMaxxed.app')).toBe('outside')
    expect(placeProblem('/Users/me/Downloads/RetroMaxxed 2.app')).toBe('outside')
    expect(placeProblem('/Volumes/RetroMaxxed/RetroMaxxed.app')).toBe('outside')
    // A dev run (no bundle) gets no line.
    expect(placeProblem(null)).toBeNull()
  })

  it('reads the real chip even when the copy runs translated', () => {
    expect(hardwareArch('x64', true)).toBe('arm64')
    expect(hardwareArch('arm64', false)).toBe('arm64')
    expect(hardwareArch('x64', false)).toBe('x64')
    expect(intelOnAppleChip('x64', 'arm64')).toBe(true)
    expect(intelOnAppleChip('arm64', 'arm64')).toBe(false)
    expect(intelOnAppleChip('x64', 'x64')).toBe(false)
  })
})

describe('which version may be taken', () => {
  it('takes a newer version only, for the real chip', () => {
    expect(planMacUpdate({ current: v('1.0.0'), latest: v('1.0.1'), appArch: 'x64', hardware: 'arm64' })).toEqual({
      kind: 'update',
      version: v('1.0.1'),
      arch: 'arm64'
    })
    expect(planMacUpdate({ current: v('1.0.1'), latest: v('1.0.0'), appArch: 'arm64', hardware: 'arm64' })).toEqual({ kind: 'none' })
  })

  it('never takes an equal version, except Intel-on-Apple-chip to the Apple chip copy', () => {
    expect(planMacUpdate({ current: v('1.0.0'), latest: v('1.0.0'), appArch: 'x64', hardware: 'x64' })).toEqual({ kind: 'none' })
    expect(planMacUpdate({ current: v('1.0.0'), latest: v('1.0.0'), appArch: 'arm64', hardware: 'arm64' })).toEqual({ kind: 'none' })
    expect(planMacUpdate({ current: v('1.0.0'), latest: v('1.0.0'), appArch: 'x64', hardware: 'arm64' })).toEqual({
      kind: 'chip',
      version: v('1.0.0'),
      arch: 'arm64'
    })
  })

  it('never goes from the Apple chip copy back to Intel, even for a newer version it is not asked for', () => {
    // An Apple chip copy on an Apple chip: the plan is for the real chip (arm64), never x64.
    const plan = planMacUpdate({ current: v('1.0.0'), latest: v('1.0.1'), appArch: 'arm64', hardware: 'arm64' })
    expect(plan).toEqual({ kind: 'update', version: v('1.0.1'), arch: 'arm64' })
  })
})

const SHA = 'A'.repeat(86) + '=='
const manifestText = (version: string, files: string) => `version: ${version}
files:
${files}
path: RetroMaxxed-${version}-mac-arm64.zip
sha512: ${SHA}
releaseDate: '2026-12-31T00:00:00.000Z'
`
const fileEntry = (name: string, size: number, sha = SHA) => `  - url: ${name}
    sha512: ${sha}
    size: ${size}
`

describe('latest-mac.yml', () => {
  it('reads the files, and picks the one zip for the version and chip', () => {
    const text = manifestText('1.0.1', fileEntry('RetroMaxxed-1.0.1-mac-x64.zip', 100) + fileEntry('RetroMaxxed-1.0.1-mac-arm64.zip', 90))
    const m = parseLatestMac(text)
    expect(m?.version).toBe('1.0.1')
    expect(pickMacZip(m!, v('1.0.1'), 'arm64')).toEqual({ name: 'RetroMaxxed-1.0.1-mac-arm64.zip', sha512: SHA, size: 90 })
    expect(pickMacZip(m!, v('1.0.1'), 'x64')?.size).toBe(100)
    expect(macZipName('1.0.1', 'arm64')).toBe('RetroMaxxed-1.0.1-mac-arm64.zip')
  })

  it('refuses a damaged file: no SHA-512, a short SHA-512, a missing size, or no files', () => {
    expect(parseLatestMac(manifestText('1.0.1', fileEntry('RetroMaxxed-1.0.1-mac-x64.zip', 100).replace(/    sha512:.*\n/, '')))).toBeNull()
    expect(parseLatestMac(manifestText('1.0.1', fileEntry('RetroMaxxed-1.0.1-mac-x64.zip', 100, 'abc')))).toBeNull()
    expect(parseLatestMac(manifestText('1.0.1', fileEntry('RetroMaxxed-1.0.1-mac-x64.zip', 100).replace(/    size:.*\n/, '')))).toBeNull()
    expect(parseLatestMac('version: 1.0.1\npath: x.zip\n')).toBeNull()
    expect(parseLatestMac('')).toBeNull()
  })

  it('does not take the top-level copy of the SHA-512 for a file', () => {
    const text = manifestText('1.0.1', fileEntry('RetroMaxxed-1.0.1-mac-x64.zip', 100, 'B'.repeat(86) + '=='))
    const m = parseLatestMac(text)
    expect(pickMacZip(m!, v('1.0.1'), 'x64')?.sha512).toBe('B'.repeat(86) + '==')
  })

  it('refuses a zip that is not named for this version, or named twice', () => {
    const m = parseLatestMac(manifestText('1.0.1', fileEntry('RetroMaxxed-1.0.2-mac-x64.zip', 100)))
    expect(pickMacZip(m!, v('1.0.1'), 'x64')).toBeNull()
    const twice = parseLatestMac(manifestText('1.0.1', fileEntry('RetroMaxxed-1.0.1-mac-x64.zip', 100) + fileEntry('RetroMaxxed-1.0.1-mac-x64.zip', 100)))
    expect(pickMacZip(twice!, v('1.0.1'), 'x64')).toBeNull()
  })
})

describe('the bundle check', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(`${tmpdir()}/mac-update-bundle-`)
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const makeBundle = async (name: string, id: string, version: string) => {
    const dir = `${root}/${name}`
    mkdirSync(`${dir}/Contents/MacOS`, { recursive: true })
    await writeFile(`${dir}/Contents/MacOS/RetroMaxxed`, 'binary')
    await writeFile(`${dir}/Contents/Info.plist`, plist(id, version))
    return dir
  }
  const plist = (id: string, version: string) =>
    `<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`
  const reader = (id: string, version: string, sign = true) => ({
    plistValue: (_b: string, key: string) => (key === 'CFBundleIdentifier' ? id : key === 'CFBundleShortVersionString' ? version : null),
    codesignOk: () => sign
  })

  it('accepts the right id, version and signature', async () => {
    const app = await makeBundle('new.app', MAC_BUNDLE_ID, '1.0.1')
    expect(checkBundle(app, { version: '1.0.1' }, reader(MAC_BUNDLE_ID, '1.0.1'))).toEqual({ ok: true })
  })

  it('refuses another bundle id, another version, or a failed signature', async () => {
    const app = await makeBundle('new.app', MAC_BUNDLE_ID, '1.0.1')
    expect(checkBundle(app, { version: '1.0.1' }, reader('com.other', '1.0.1'))).toEqual({ ok: false, problem: 'bundle-id' })
    expect(checkBundle(app, { version: '1.0.2' }, reader(MAC_BUNDLE_ID, '1.0.1'))).toEqual({ ok: false, problem: 'version' })
    expect(checkBundle(app, { version: '1.0.1' }, reader(MAC_BUNDLE_ID, '1.0.1', false))).toEqual({ ok: false, problem: 'unreadable' })
  })

  it('reads a missing plist value as unreadable, not as fine', async () => {
    const app = await makeBundle('new.app', MAC_BUNDLE_ID, '1.0.1')
    const none = { plistValue: () => null, codesignOk: () => true }
    expect(checkBundle(app, { version: '1.0.1' }, none)).toEqual({ ok: false, problem: 'unreadable' })
  })

  it.skipIf(process.platform === 'win32')('refuses a link that leads out of the bundle', async () => {
    const app = await makeBundle('linked.app', MAC_BUNDLE_ID, '1.0.1')
    await writeFile(`${root}/outside.txt`, 'not part of the app')
    symlinkSync(`${root}/outside.txt`, `${app}/Contents/leak`)
    expect(linksStayInside(app)).toBe(false)
    expect(checkBundle(app, { version: '1.0.1' }, reader(MAC_BUNDLE_ID, '1.0.1'))).toEqual({ ok: false, problem: 'outside-link' })
  })

  it('needs exactly one .app in the unpacked folder', async () => {
    const empty = `${root}/empty`
    mkdirSync(empty)
    expect(findSingleApp(empty)).toEqual({ ok: false, problem: 'no-app' })
    mkdirSync(`${root}/many`)
    mkdirSync(`${root}/many/A.app`)
    mkdirSync(`${root}/many/B.app`)
    expect(findSingleApp(`${root}/many`)).toEqual({ ok: false, problem: 'many-apps' })
    mkdirSync(`${root}/one`)
    mkdirSync(`${root}/one/RetroMaxxed.app`)
    expect(findSingleApp(`${root}/one`)).toEqual({ ok: true, app: `${root}/one/RetroMaxxed.app` })
  })
})

describe('the swap, with fake bundles', () => {
  let root: string
  let current: string
  let staged: string
  let previous: string
  beforeEach(async () => {
    root = await mkdtemp(`${tmpdir()}/mac-update-swap-`)
    current = `${root}/RetroMaxxed.app`
    staged = `${root}/.RetroMaxxed-update-x/unpacked/RetroMaxxed.app`
    previous = `${root}/${previousName('RetroMaxxed.app')}`
    for (const [path, text] of [
      [current, 'old'],
      [staged, 'new']
    ] as const) {
      mkdirSync(path, { recursive: true })
      writeFileSync(`${path}/marker.txt`, text)
    }
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const markerAt = (path: string) => (existsSync(`${path}/marker.txt`) ? readFileSync(`${path}/marker.txt`, 'utf8') : null)

  it('puts the new copy in place and keeps the old one hidden', () => {
    expect(swapBundles(current, staged, previous)).toEqual({ ok: true })
    expect(markerAt(current)).toBe('new')
    expect(markerAt(previous)).toBe('old')
    expect(existsSync(staged)).toBe(false)
  })

  it('leaves one complete app after an interruption after the first step', () => {
    expect(() =>
      swapBundles(current, staged, previous, {
        afterStep: (step) => {
          if (step === 'moved-old') throw new Error('power cut')
        }
      })
    ).toThrow('power cut')
    // The old copy is whole under its hidden name, and the new one is whole where it was staged.
    expect(markerAt(previous)).toBe('old')
    expect(markerAt(staged)).toBe('new')
  })

  it('leaves the new copy in place after an interruption after the second step', () => {
    expect(() =>
      swapBundles(current, staged, previous, {
        afterStep: (step) => {
          if (step === 'moved-new') throw new Error('power cut')
        }
      })
    ).toThrow('power cut')
    expect(markerAt(current)).toBe('new')
    expect(markerAt(previous)).toBe('old')
  })

  it('puts the old copy back when the new one cannot be moved in', () => {
    rmSync(staged, { recursive: true, force: true })
    const result = swapBundles(current, staged, previous)
    expect(result).toEqual({ ok: false, step: 'move-new', rolledBack: true })
    expect(markerAt(current)).toBe('old')
    expect(existsSync(previous)).toBe(false)
  })

  it('refuses to move the old copy when its hidden name is taken, and says so', () => {
    mkdirSync(previous)
    writeFileSync(`${previous}/marker.txt`, 'older')
    const result = swapBundles(current, staged, previous)
    expect(result.ok).toBe(false)
    expect(markerAt(current)).toBe('old')
    expect(markerAt(staged)).toBe('new')
  })

  it('removes the hidden old copy after the new version starts, only when it is the same app and older', () => {
    mkdirSync(previous)
    writeFileSync(`${previous}/marker.txt`, 'old')
    const plistOf = (version: string) => ({
      plistValue: (bundle: string, key: string) => {
        if (!existsSync(bundle)) return null
        return key === 'CFBundleIdentifier' ? MAC_BUNDLE_ID : key === 'CFBundleShortVersionString' ? version : null
      }
    })
    // A hidden copy of the same version is kept.
    expect(removePreviousAfterStart(previous, 'RetroMaxxed.app', v('1.0.1'), plistOf('1.0.1'))).toBe(false)
    expect(existsSync(previous)).toBe(true)
    // A hidden copy of an older version is removed.
    expect(removePreviousAfterStart(previous, 'RetroMaxxed.app', v('1.0.1'), plistOf('1.0.0'))).toBe(true)
    expect(existsSync(previous)).toBe(false)
    // Another name is never touched.
    mkdirSync(`${root}/.Other.app.previous`)
    expect(removePreviousAfterStart(`${root}/.Other.app.previous`, 'RetroMaxxed.app', v('1.0.1'), plistOf('1.0.0'))).toBe(false)
    expect(existsSync(`${root}/.Other.app.previous`)).toBe(true)
    expect(stagingName(v('1.0.1'), 'abc')).toBe('.RetroMaxxed-update-1.0.1-abc')
  })
})

describe('the download and check, with a fake source', () => {
  let root: string
  let bundle: string
  beforeEach(async () => {
    root = await mkdtemp(`${tmpdir()}/mac-update-stage-`)
    mkdirSync(`${root}/Applications/RetroMaxxed.app`, { recursive: true })
    bundle = `${root}/Applications/RetroMaxxed.app`
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const payload = new TextEncoder().encode('pretend zip bytes '.repeat(50))
  const digest = createHash('sha512').update(payload).digest('base64')
  const file = { name: 'RetroMaxxed-1.0.1-mac-arm64.zip', sha512: digest, size: payload.byteLength }
  const url = 'https://github.com/go2max/retromaxxed/releases/download/v1.0.1/RetroMaxxed-1.0.1-mac-arm64.zip'

  // A fake source: the same reply shape the real https transport gives.
  const source = (bytes: Uint8Array, opts: { status?: number; location?: string; contentLength?: number } = {}): Transport => async () => ({
    status: opts.status ?? 200,
    header: (name: string) => {
      const key = name.toLowerCase()
      if (key === 'content-length') return String(opts.contentLength ?? bytes.byteLength)
      if (key === 'location') return opts.location ?? null
      return null
    },
    body: (async function* () {
      yield bytes
    })(),
    discard: () => undefined
  })
  const tools = (free: number | null): MacTools => ({
    unzip: async (_zip, dest) => {
      mkdirSync(`${dest}/RetroMaxxed.app/Contents`, { recursive: true })
    },
    plistValue: (_b, key) => (key === 'CFBundleIdentifier' ? MAC_BUNDLE_ID : key === 'CFBundleShortVersionString' ? '1.0.1' : null),
    codesignOk: () => true,
    freeBytes: async () => free
  })
  const run = (transport: Transport, free: number | null = 10 * 1024 ** 3, theUrl = url) =>
    stageUpdateZip({ bundle, version: v('1.0.1'), file, url: theUrl, transport, tools: tools(free), stamp: 'abc' })
  const leftovers = () => readdirSync(`${root}/Applications`).filter((n) => n.startsWith('.RetroMaxxed-update'))

  it('downloads, checks and unpacks the zip into a new hidden folder', async () => {
    const result = await run(source(payload))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.version).toBe('1.0.1')
    expect(existsSync(result.app)).toBe(true)
    expect(leftovers()).toEqual([stagingName(v('1.0.1'), 'abc')])
  })

  it('deletes the file and says so when the SHA-512 is not the one listed', async () => {
    const other = new TextEncoder().encode('different bytes of the same length '.repeat(50).slice(0, payload.byteLength))
    const result = await run(source(other))
    expect(result).toEqual({ ok: false, reason: 'SHA-512 differs from latest-mac.yml' })
    expect(leftovers()).toEqual([])
  })

  it('refuses a size that is not the listed one, before and after the download', async () => {
    expect(await run(source(payload, { contentLength: payload.byteLength + 1 }))).toEqual({ ok: false, reason: 'size differs from latest-mac.yml' })
    expect(await run(source(payload.slice(0, 10), { contentLength: 10 }))).toEqual({ ok: false, reason: 'size differs from latest-mac.yml' })
    expect(leftovers()).toEqual([])
  })

  it('stops when more bytes come than the list says', async () => {
    const more = new Uint8Array(payload.byteLength + 5)
    expect(await run(source(more, { contentLength: payload.byteLength }))).toEqual({ ok: false, reason: 'more bytes than latest-mac.yml says' })
    expect(leftovers()).toEqual([])
  })

  it('refuses a redirect to another host, and a non-https address, before any bytes', async () => {
    const result = await run(source(payload, { status: 302, location: 'https://evil.example/x.zip' }))
    expect(result.ok).toBe(false)
    expect(await run(source(payload), 10 * 1024 ** 3, 'http://github.com/x.zip')).toEqual({ ok: false, reason: 'not https' })
    expect(leftovers()).toEqual([])
  })

  it('refuses before downloading when the room is not there', async () => {
    expect(await run(source(payload), 1024)).toEqual({ ok: false, reason: 'not enough room' })
    expect(leftovers()).toEqual([])
  })

  it('reports a not-found answer as plain words', async () => {
    expect(await run(source(payload, { status: 404 }))).toEqual({ ok: false, reason: 'http 404' })
  })
})

describe('downloads that were never installed', () => {
  it('only our own folder names count as left over', () => {
    const mine = stagingName([1, 2, 0], 'abcd1234efgh5678')
    expect(leftoverStagings([mine, 'RetroMaxxed.app', '.RetroMaxxed.app.previous', '.RetroMaxxed-update-notes', `${mine}.app`, 'Other.app'])).toEqual([mine])
  })
})
