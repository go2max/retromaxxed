#!/usr/bin/env node
// Runs the Mac copy's own update on a real Mac, with two tiny ad-hoc signed bundles and no network:
//   a) reads a latest-mac.yml (served by a local fake source), picks the zip for this Mac's chip, and plans the update;
//   b) downloads that zip into a new hidden folder next to the old copy, checks SHA-512 and size, unpacks it with
//      /usr/bin/ditto and checks the bundle (plutil, codesign --verify --deep --strict);
//   c) refuses a zip with a wrong SHA-512 and a zip of another bundle id, and leaves no folder behind;
//   d) swaps the new copy in (the old one goes to its hidden neighbour) and starts it;
//   e) removes the hidden old copy after the new version has started.
// The rules and the steps are in src/core/mac-update.ts; this script loads that file with Vite's bundler (no new package).
// Only the temporary folder is written. Run on a Mac: node scripts/check-mac-update.mjs
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

if (process.platform !== 'darwin') {
  console.error('check-mac-update: run this on a Mac (it uses ditto, plutil and codesign).')
  process.exit(1)
}

const work = await mkdtemp(`${tmpdir()}/rk3326-mac-update-`)
const results = []
let corePath = null
let entryPath = null
const pass = (name) => results.push({ name, ok: true })
const fail = (name, why) => results.push({ name, ok: false, why })

try {
  // 1. Bundle the core rules with Vite (the project's own bundler), so this script can import them.
  const { build } = await import(`${root}node_modules/vite/dist/node/index.js`)
  entryPath = `${root}node_modules/.check-mac-update-entry.ts`
  writeFileSync(entryPath, `export * from ${JSON.stringify(`${root}src/core/mac-update`)}\nexport { httpsTransport } from ${JSON.stringify(`${root}src/core/system-download`)}\n`)
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    root,
    build: {
      write: false,
      target: 'node22',
      minify: false,
      ssr: entryPath,
      rollupOptions: { output: { format: 'es', entryFileNames: 'core.mjs' } }
    }
  })
  const chunk = (Array.isArray(built) ? built : [built])[0].output.find((o) => o.fileName === 'core.mjs')
  // Inside the project, so that its packages are found from there. Removed again at the end.
  corePath = `${root}node_modules/.check-mac-update-core.mjs`
  writeFileSync(corePath, chunk.code)
  const core = await import(corePath)

  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const hardware = arch // the runner's own chip; the "running copy" below is a fake Intel build when it is asked for

  // Two bundles: the old copy (1.0.0) and the new one (1.0.1). Each is ad-hoc signed like the release.
  const makeApp = (dir, id, version) => {
    mkdirSync(`${dir}/Contents/MacOS`, { recursive: true })
    writeFileSync(
      `${dir}/Contents/Info.plist`,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleExecutable</key><string>RetroMaxxed</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`
    )
    const exe = `${dir}/Contents/MacOS/RetroMaxxed`
    writeFileSync(exe, '#!/bin/sh\nif [ -n "$RK3326_MAC_UPDATE_MARK" ]; then echo "$RK3326_MAC_UPDATE_VERSION" >> "$RK3326_MAC_UPDATE_MARK"; fi\nexit 0\n')
    chmodSync(exe, 0o755)
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', dir], { stdio: 'ignore' })
  }
  const plutil = (bundle, key) => {
    try {
      return execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', `${bundle}/Contents/Info.plist`], { encoding: 'utf8' }).trim()
    } catch {
      return null
    }
  }
  const codesignOk = (bundle) => {
    try {
      execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }
  // Free bytes in a folder, from df (kilobytes available, column 4).
  const freeBytes = async (folder) => {
    try {
      const line = execFileSync('/bin/df', ['-k', folder], { encoding: 'utf8' }).trim().split('\n').pop()
      return Number(line.split(/\s+/)[3]) * 1024
    } catch {
      return null
    }
  }
  const tools = {
    unzip: async (zip, dest) => {
      execFileSync('/usr/bin/ditto', ['-x', '-k', zip, dest])
    },
    plistValue,
    codesignOk,
    freeBytes
  }
  function plistValue(bundle, key) {
    return plutil(bundle, key)
  }

  const oldApp = `${work}/Applications/RetroMaxxed.app`
  const newSrc = `${work}/release/RetroMaxxed.app`
  const badSrc = `${work}/bad/RetroMaxxed.app`
  makeApp(oldApp, core.MAC_BUNDLE_ID, '1.0.0')
  makeApp(newSrc, core.MAC_BUNDLE_ID, '1.0.1')
  makeApp(badSrc, 'com.example.other', '1.0.1')

  // The zips, named as electron-builder names them, and the latest-mac.yml that lists them.
  const zipOf = (appDir, name) => {
    const zip = `${work}/serve/${name}`
    mkdirSync(`${work}/serve`, { recursive: true })
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appDir, zip])
    return zip
  }
  const newZipX64 = zipOf(newSrc, 'RetroMaxxed-1.0.1-mac-x64.zip')
  const newZipArm = zipOf(newSrc, 'RetroMaxxed-1.0.1-mac-arm64.zip')
  // Another file name: under the good one's name it would replace it.
  const badZip = zipOf(badSrc, 'other-app.zip')
  const digest = (path) => createHash('sha512').update(readFileSync(path)).digest('base64')
  const entry = (zip) => `  - url: ${zip.slice(zip.lastIndexOf('/') + 1)}\n    sha512: ${digest(zip)}\n    size: ${statSync(zip).size}\n`
  const manifestText = `version: 1.0.1
files:
${entry(newZipX64)}${entry(newZipArm)}path: RetroMaxxed-1.0.1-mac-${arch}.zip
sha512: ${digest(newZipArm)}
releaseDate: '2026-12-31T00:00:00.000Z'
`
  const manifestPath = `${work}/serve/latest-mac.yml`
  writeFileSync(manifestPath, manifestText)

  // A local source through an injected fetch: the same reply shape the real https transport gives. No network.
  const served = new Map()
  served.set('latest-mac.yml', manifestPath)
  served.set(newZipX64.slice(newZipX64.lastIndexOf('/') + 1), newZipX64)
  served.set(newZipArm.slice(newZipArm.lastIndexOf('/') + 1), newZipArm)
  const source = (name, override) => async () => {
    const path = override ?? served.get(name)
    if (!path) return { status: 404, header: () => null, body: (async function* () {})(), discard: () => undefined }
    const size = statSync(path).size
    return {
      status: 200,
      header: (h) => (h.toLowerCase() === 'content-length' ? String(size) : null),
      body: createReadStream(path),
      discard: () => undefined
    }
  }
  const transportFor = (name, override) => {
    const inner = source(name, override)
    return (url, init) => inner(url, init)
  }
  const manifestUrl = 'https://github.com/go2max/retromaxxed/releases/latest/download/latest-mac.yml'
  const zipUrl = (name) => `https://github.com/go2max/retromaxxed/releases/download/v1.0.1/${name}`

  // a) Read the manifest, plan the update, pick the zip for this chip.
  const transportManifest = (url) => transportFor(url.slice(url.lastIndexOf('/') + 1))(url)
  const manifestRead = await core.fetchManifestFrom(manifestUrl, transportManifest, new AbortController().signal)
  const current = [1, 0, 0]
  const plan = core.planMacUpdate({ current, latest: [1, 0, 1], appArch: 'x64', hardware: hardware })
  const want = core.pickMacZip(manifestRead, [1, 0, 1], plan.arch ?? hardware)
  if (manifestRead.version === '1.0.1' && plan.kind === 'update' && want && want.name === `RetroMaxxed-1.0.1-mac-${hardware}.zip`) {
    pass(`a) latest-mac.yml read, the ${hardware} zip picked for this Mac`)
  } else fail('a) latest-mac.yml read, the zip picked', JSON.stringify({ version: manifestRead.version, plan, want }))

  // b) Download into a new hidden folder next to the old copy, check, unpack, check the bundle.
  const transportZip = (url) => transportFor(url.slice(url.lastIndexOf('/') + 1))(url)
  const staged = await core.stageUpdateZip({
    bundle: oldApp,
    version: [1, 0, 1],
    file: want,
    url: zipUrl(want.name),
    transport: transportZip,
    tools,
    stamp: 'check'
  })
  if (staged.ok && plutil(staged.app, 'CFBundleShortVersionString') === '1.0.1') pass('b) zip downloaded, SHA-512 and size checked, unpacked, bundle checked')
  else fail('b) zip downloaded and checked', JSON.stringify(staged))

  // c) A wrong SHA-512 is refused and leaves nothing; another bundle id is refused at the bundle check.
  // Not the other zip's checksum: both hold the same made-up app, so theirs is the same.
  const wrong = { ...want, sha512: createHash('sha512').update('something else').digest('base64') }
  const refused = await core.stageUpdateZip({ bundle: oldApp, version: [1, 0, 1], file: wrong, url: zipUrl(want.name), transport: transportZip, tools, stamp: 'wrong' })
  const leftoversWrong = readdirSync(`${work}/Applications`).filter((n) => n.includes('wrong'))
  if (!refused.ok && refused.reason.startsWith('SHA-512') && leftoversWrong.length === 0) pass('c) a wrong SHA-512 is refused and the folder is removed')
  else fail('c) wrong SHA-512 refused', JSON.stringify(refused))
  // The other-id zip is listed under the same name, with its own digest.
  const badEntry = { name: `RetroMaxxed-1.0.1-mac-${hardware}.zip`, sha512: digest(badZip), size: statSync(badZip).size }
  const badServed = `${work}/serve/bad-${hardware}.zip`
  writeFileSync(badServed, readFileSync(badZip))
  const badRefused = await core.stageUpdateZip({
    bundle: oldApp,
    version: [1, 0, 1],
    file: badEntry,
    url: zipUrl(badEntry.name),
    transport: transportFor(badEntry.name, badServed),
    tools,
    stamp: 'otherid'
  })
  if (!badRefused.ok && badRefused.reason === 'bundle-id') pass('c) a zip of another bundle id is refused at the bundle check')
  else fail('c) another bundle id refused', JSON.stringify(badRefused))

  // d) Swap in the new copy (old one goes to its hidden neighbour), start it, check it runs and says its version.
  if (staged.ok) {
    const previous = `${work}/Applications/${core.previousName('RetroMaxxed.app')}`
    const swap = core.swapBundles(oldApp, staged.app, previous)
    const mark = `${work}/started.txt`
    let started = false
    if (swap.ok) {
      execFileSync(`${oldApp}/Contents/MacOS/RetroMaxxed`, [], {
        env: { ...process.env, RK3326_MAC_UPDATE_MARK: mark, RK3326_MAC_UPDATE_VERSION: plutil(oldApp, 'CFBundleShortVersionString') }
      })
      started = existsSync(mark) && readFileSync(mark, 'utf8').trim() === '1.0.1'
    }
    const signedNow = codesignOk(oldApp)
    if (swap.ok && started && signedNow && plutil(previous, 'CFBundleShortVersionString') === '1.0.0') pass('d) new copy in place, old copy hidden, new copy starts and reports 1.0.1')
    else fail('d) swap and start', JSON.stringify({ swap, started, signedNow }))

    // e) After the new copy's start, the hidden old copy goes; a copy of the same version is kept.
    const removed = core.removePreviousAfterStart(previous, 'RetroMaxxed.app', [1, 0, 1], { plistValue })
    if (removed && !existsSync(previous)) pass('e) the hidden 1.0.0 copy is removed after the 1.0.1 start')
    else fail('e) hidden copy removed', JSON.stringify({ removed, still: existsSync(previous) }))
  }

  // f) The real thing, only with --real: the newest published release from GitHub, over the app's own transport. Shows
  //    what made-up apps can't: that our real package passes the strict signature check and starts after the swap.
  if (process.argv.includes('--real')) {
    const { httpsTransport } = core
    const real = await core.fetchManifestFrom(manifestUrl, httpsTransport(), new AbortController().signal)
    const version = real.version.split('.').map(Number)
    const file = core.pickMacZip(real, version, hardware)
    const oldReal = `${work}/Real/RetroMaxxed.app`
    makeApp(oldReal, core.MAC_BUNDLE_ID, '0.0.1')
    const got = await core.stageUpdateZip({
      bundle: oldReal,
      version,
      file,
      url: `https://github.com/go2max/retromaxxed/releases/download/v${real.version}/${file.name}`,
      transport: httpsTransport(),
      tools,
      stamp: 'realrelease'
    })
    if (!got.ok) fail(`f) ${file.name} from GitHub downloaded and checked`, JSON.stringify(got))
    else {
      const marks = execFileSync('/usr/bin/xattr', ['-r', got.app], { encoding: 'utf8' })
      const swapped = core.swapBundles(oldReal, got.app, `${work}/Real/${core.previousName('RetroMaxxed.app')}`)
      let start = 'not started'
      try {
        execFileSync(`${oldReal}/Contents/MacOS/RetroMaxxed`, [], { env: { ...process.env, RK3326_SELF_CHECK: '1' }, timeout: 90_000, stdio: 'ignore' })
        start = 'ok'
      } catch (error) {
        start = `exit ${error.status ?? error.signal}`
      }
      if (swapped.ok && start === 'ok' && codesignOk(oldReal)) pass(`f) the real ${file.name}: downloaded, checked, swapped in, its own checks pass. Quarantine marks: ${marks.includes('com.apple.quarantine') ? 'yes' : 'none'}`)
      else fail('f) the real release after the swap', JSON.stringify({ swapped, start, signed: codesignOk(oldReal) }))
    }
  }
} catch (error) {
  fail('unexpected error', error instanceof Error ? error.message : String(error))
} finally {
  // Only the temporary folder this script made is removed.
  await rm(work, { recursive: true, force: true })
  for (const made of [corePath, entryPath]) if (made) await rm(made, { force: true })
}

for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : `: ${r.why}`}`)
const failed = results.filter((r) => !r.ok)
if (failed.length > 0 || results.length < 5) {
  console.error(`check-mac-update: ${failed.length} problem(s)`)
  process.exit(1)
}
console.log('check-mac-update: all steps passed')
