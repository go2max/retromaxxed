import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkDownload,
  DEFAULT_UPDATE_SETTINGS,
  downloadBytes,
  fileNameFor,
  isAllowedUrl,
  isNewer,
  nameAt,
  parseRelease,
  parseSums,
  parseVersion,
  readUpdateSettings,
  sha256Hex,
  uniqueName,
  type FetchLike
} from '../src/core/app-update'

// The main-process part needs Electron. The tests give it a temp folder for the settings and the Downloads folder.
const paths = vi.hoisted(() => ({ userData: '', downloads: '' }))
vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.1.0',
    getPath: (name: string) => (name === 'downloads' ? paths.downloads : paths.userData)
  },
  net: { fetch: () => Promise.reject(new Error('the real network is not used in tests')) },
  shell: { showItemInFolder: () => undefined },
  ipcMain: { handle: () => undefined }
}))

const main = await import('../src/main/app-update')

describe('version rules', () => {
  it('reads plain versions only', () => {
    expect(parseVersion('v1.2.3')).toEqual([1, 2, 3])
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3])
    for (const bad of ['v1.2.3-beta.1', 'v1.2', '01.2.3', 'v1.2.3 ', 'latest', '', null, 7]) {
      expect(parseVersion(bad)).toBeNull()
    }
  })

  it('offers only a higher version, never the same or an older one', () => {
    expect(isNewer([0, 2, 0], [0, 1, 9])).toBe(true)
    expect(isNewer([1, 0, 0], [0, 9, 9])).toBe(true)
    expect(isNewer([0, 1, 0], [0, 1, 0])).toBe(false)
    expect(isNewer([0, 0, 9], [0, 1, 0])).toBe(false)
  })
})

describe('release JSON', () => {
  const asset = (name: string, size = 10) => ({ name, size, browser_download_url: `https://github.com/go2max/rk3326-studio/releases/download/v1.0.0/${name}` })
  const good = { tag_name: 'v1.0.0', draft: false, prerelease: false, assets: [asset('a-linux-x64.AppImage')] }

  it('takes a published release', () => {
    const parsed = parseRelease(good)
    expect(parsed.ok && parsed.release.version).toEqual([1, 0, 0])
  })

  it('refuses drafts and pre-releases, which are never offered', () => {
    expect(parseRelease({ ...good, draft: true })).toEqual({ ok: false, reason: 'not-a-release' })
    expect(parseRelease({ ...good, prerelease: true })).toEqual({ ok: false, reason: 'not-a-release' })
    expect(parseRelease({ ...good, draft: undefined })).toEqual({ ok: false, reason: 'not-a-release' })
  })

  it('reports damaged JSON as broken, not as fine', () => {
    for (const bad of [null, 'text', [], { ...good, tag_name: 'v1.0.0-rc1' }, { tag_name: 'v1.0.0', draft: false, prerelease: false }]) {
      expect(parseRelease(bad)).toEqual({ ok: false, reason: 'broken' })
    }
  })

  it('leaves out assets with odd names, odd sizes or no size', () => {
    const parsed = parseRelease({
      ...good,
      assets: [asset('..\\evil.exe'), asset('ok.zip', 0), asset('ok2.zip', -4), asset('fine-linux-x64.AppImage'), { name: 'x.zip' }]
    })
    expect(parsed.ok && parsed.release.assets.map((a) => a.name)).toEqual(['fine-linux-x64.AppImage'])
  })
})

describe('the file for this system', () => {
  const v = [1, 2, 3] as const
  it('uses the exact names the package workflow makes', () => {
    expect(fileNameFor(v, { platform: 'darwin', arch: 'arm64' })).toBe('RK3326-Studio-1.2.3-mac-arm64.zip')
    expect(fileNameFor(v, { platform: 'darwin', arch: 'x64' })).toBe('RK3326-Studio-1.2.3-mac-x64.zip')
    expect(fileNameFor(v, { platform: 'win32', arch: 'x64', portable: true })).toBe('RK3326-Studio-1.2.3-win-x64.exe')
    expect(fileNameFor(v, { platform: 'win32', arch: 'x64', installer: true })).toBe('RK3326-Studio-Setup-1.2.3-win-x64.exe')
    expect(fileNameFor(v, { platform: 'win32', arch: 'x64' })).toBe('RK3326-Studio-1.2.3-win-x64.zip')
    expect(fileNameFor(v, { platform: 'linux', arch: 'x64' })).toBe('RK3326-Studio-1.2.3-linux-x64.AppImage')
  })

  it('gives nothing for a system or chip with no file', () => {
    expect(fileNameFor(v, { platform: 'linux', arch: 'arm64' })).toBeNull()
    expect(fileNameFor(v, { platform: 'freebsd', arch: 'x64' })).toBeNull()
    expect(fileNameFor(v, { platform: 'win32', arch: 'ia32', portable: true })).toBeNull()
  })
})

describe('checksum list and address rules', () => {
  const hash = 'a'.repeat(64)
  it('reads the list, ignores lines that do not fit, and gives null for an empty list', () => {
    const sums = parseSums(`${hash}  RK3326-Studio-1.2.3-mac-arm64.zip\nnot a line\n${'B'.repeat(64)} *other.exe\r\n`)
    expect(sums?.get('RK3326-Studio-1.2.3-mac-arm64.zip')).toBe(hash)
    expect(sums?.get('other.exe')).toBe('b'.repeat(64))
    expect(parseSums('garbage')).toBeNull()
  })

  it('allows only https addresses on GitHub hosts', () => {
    expect(isAllowedUrl('https://api.github.com/repos/go2max/rk3326-studio/releases/latest')).toBe(true)
    expect(isAllowedUrl('https://objects.githubusercontent.com/x/y')).toBe(true)
    for (const bad of [
      'http://github.com/x',
      'https://example.com/x',
      'https://github.com.evil.example/x',
      'https://user:pass@github.com/x',
      'https://github.com:8443/x',
      'not a url'
    ]) {
      expect(isAllowedUrl(bad)).toBe(false)
    }
  })

  it('saves under a free name: the same name, then (2), (3)', () => {
    expect(nameAt('a.zip', 1)).toBe('a.zip')
    expect(nameAt('a.zip', 3)).toBe('a (3).zip')
    const taken = new Set(['a.zip', 'a (2).zip'])
    expect(uniqueName('a.zip', (c) => taken.has(c))).toBe('a (3).zip')
  })

  it('reads settings: on by default, a damaged file gives the defaults', () => {
    expect(readUpdateSettings(null)).toEqual(DEFAULT_UPDATE_SETTINGS)
    expect(readUpdateSettings({ enabled: false, skipped: 'v9.0.0' })).toEqual({ enabled: false, skipped: '9.0.0' })
    expect(readUpdateSettings({ enabled: 'no', skipped: 'latest' })).toEqual({ enabled: true, skipped: null })
  })
})

describe('download', () => {
  const limits = { maxBytes: 100, stallMs: 200, overallMs: 2000 }
  const bodyOf = (text: string) => new Response(text, { status: 200 })
  const fetchThat =
    (handler: (url: string) => Response | Promise<Response>): FetchLike =>
    (url) =>
      Promise.resolve(handler(url))

  it('takes the bytes of a normal answer', async () => {
    const bytes = await downloadBytes(fetchThat(() => bodyOf('hello')), 'https://github.com/a', limits)
    expect(new TextDecoder().decode(bytes)).toBe('hello')
  })

  it('follows a redirect only to a GitHub host', async () => {
    const ok = await downloadBytes(
      fetchThat((url) => (url.startsWith('https://github.com/') ? new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/f' } }) : bodyOf('x'))),
      'https://github.com/a',
      limits
    )
    expect(new TextDecoder().decode(ok)).toBe('x')
    await expect(
      downloadBytes(fetchThat(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/f' } })), 'https://github.com/a', limits)
    ).rejects.toMatchObject({ problem: 'host' })
  })

  it('refuses a redirect loop', async () => {
    await expect(
      downloadBytes(fetchThat(() => new Response(null, { status: 302, headers: { location: 'https://github.com/again' } })), 'https://github.com/a', limits)
    ).rejects.toMatchObject({ problem: 'redirects' })
  })

  it('refuses a file over the size limit, declared or not', async () => {
    const declared = new Response('x', { status: 200, headers: { 'content-length': '5000' } })
    await expect(downloadBytes(fetchThat(() => declared), 'https://github.com/a', limits)).rejects.toMatchObject({ problem: 'too-large' })
    await expect(downloadBytes(fetchThat(() => bodyOf('y'.repeat(300))), 'https://github.com/a', limits)).rejects.toMatchObject({ problem: 'too-large' })
  })

  it('refuses an error answer and an offline network', async () => {
    await expect(downloadBytes(fetchThat(() => new Response('no', { status: 500 })), 'https://github.com/a', limits)).rejects.toMatchObject({ problem: 'http' })
    await expect(downloadBytes(() => Promise.reject(new TypeError('offline')), 'https://github.com/a', limits)).rejects.toMatchObject({ problem: 'http' })
  })

  it('gives up on a body that goes quiet', async () => {
    const quiet: FetchLike = (_url, init) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              init.signal.addEventListener('abort', () => controller.error(new Error('aborted')))
            }
          }),
          { status: 200 }
        )
      )
    await expect(downloadBytes(quiet, 'https://github.com/a', limits)).rejects.toMatchObject({ problem: 'stalled' })
  })

  it('checks size and SHA-256 before a file is kept', () => {
    const problemOf = (run: () => void): string | null => {
      try {
        run()
        return null
      } catch (error) {
        return (error as { problem?: string }).problem ?? 'other'
      }
    }
    const bytes = new TextEncoder().encode('the app')
    const hash = sha256Hex(bytes)
    expect(problemOf(() => checkDownload(bytes, bytes.length, hash))).toBeNull()
    expect(problemOf(() => checkDownload(bytes, bytes.length, 'f'.repeat(64)))).toBe('hash')
    expect(problemOf(() => checkDownload(bytes.subarray(0, 3), bytes.length, hash))).toBe('size')
    expect(problemOf(() => checkDownload(bytes, bytes.length, undefined))).toBe('no-sum')
  })
})

describe('the check, against a fake GitHub', () => {
  const repo = 'https://github.com/go2max/rk3326-studio/releases/download'
  const latestApi = 'https://api.github.com/repos/go2max/rk3326-studio/releases/latest'
  const payload = new TextEncoder().encode('fake app bytes for tests')
  const digest = sha256Hex(payload)

  let calls: string[] = []
  /** Builds the fake GitHub's answers for one scenario. */
  function fakeGitHub(options: { tag?: string; draft?: boolean; prerelease?: boolean; json?: string; wrongHash?: boolean; half?: boolean; redirectTo?: string; hang?: boolean; noFile?: boolean; noSums?: boolean } = {}): FetchLike {
    const tag = options.tag ?? 'v9.9.9'
    const name = fileNameFor(parseVersion(tag)!, { platform: process.platform, arch: process.arch }) ?? 'none'
    const body = options.half ? payload.subarray(0, 5) : payload
    const sums = `${options.wrongHash ? '0'.repeat(64) : digest}  ${name}\n`
    const assets = [
      { name: options.noFile ? 'RK3326-Studio-9.9.9-somewhere-else.zip' : name, size: payload.length, browser_download_url: `${repo}/${tag}/${name}` },
      ...(options.noSums ? [] : [{ name: 'SHA256SUMS.txt', size: sums.length, browser_download_url: `${repo}/${tag}/SHA256SUMS.txt` }])
    ]
    const release = { tag_name: tag, draft: options.draft ?? false, prerelease: options.prerelease ?? false, assets }
    return (url, init) => {
      calls.push(url)
      if (url === latestApi) return Promise.resolve(new Response(options.json ?? JSON.stringify(release), { status: 200 }))
      if (url.endsWith('/SHA256SUMS.txt')) return Promise.resolve(new Response(sums, { status: 200 }))
      if (url === `${repo}/${tag}/${name}`) {
        if (options.redirectTo) return Promise.resolve(new Response(null, { status: 302, headers: { location: options.redirectTo } }))
        if (options.hang) {
          return Promise.resolve(new Response(new ReadableStream({ start(c) { init.signal.addEventListener('abort', () => c.error(new Error('aborted'))) } }), { status: 200 }))
        }
        return Promise.resolve(new Response(body, { status: 200 }))
      }
      return Promise.resolve(new Response('missing', { status: 404 }))
    }
  }

  beforeEach(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'rk3326-upd-ud-'))
    paths.downloads = await mkdtemp(join(tmpdir(), 'rk3326-upd-dl-'))
    calls = []
    main.testHooks.setSettings({ ...DEFAULT_UPDATE_SETTINGS })
    main.testHooks.setFree(() => true)
    main.testHooks.setDownloads(null)
  })

  afterEach(async () => {
    main.testHooks.setFetch(((url: string) => Promise.reject(new Error('reset ' + url))) as FetchLike)
    await rm(paths.userData, { recursive: true, force: true })
    await rm(paths.downloads, { recursive: true, force: true })
  })

  const savedFiles = async () => (await readdir(paths.downloads)).filter((n) => !n.startsWith('.'))
  const name = () => fileNameFor([9, 9, 9], { platform: process.platform, arch: process.arch })

  it('a newer release is downloaded, checked and saved under its own name', async () => {
    main.testHooks.setFetch(fakeGitHub())
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'ready', version: '9.9.9', fileName: name() })
    expect(await readFile(join(paths.downloads, name()!))).toEqual(Buffer.from(payload))
  })

  it('a second copy gets a new name and never overwrites', async () => {
    main.testHooks.setFetch(fakeGitHub())
    await main.testHooks.runCheck(true)
    await main.testHooks.runCheck(true)
    const names = await savedFiles()
    expect(names.sort()).toEqual([name(), nameAt(name()!, 2)].sort())
  })

  it('the same or an older version is not offered', async () => {
    for (const tag of ['v0.1.0', 'v0.0.9']) {
      main.testHooks.setFetch(fakeGitHub({ tag }))
      await main.testHooks.runCheck(true)
      expect(main.testHooks.getState()).toEqual({ kind: 'current' })
    }
    expect(await savedFiles()).toEqual([])
  })

  it('a draft or pre-release is never offered', async () => {
    main.testHooks.setFetch(fakeGitHub({ draft: true }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'current' })
    main.testHooks.setFetch(fakeGitHub({ prerelease: true }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'current' })
    expect(await savedFiles()).toEqual([])
  })

  it('broken JSON is reported to a person who asked, and stays quiet otherwise', async () => {
    main.testHooks.setFetch(fakeGitHub({ json: '{ not json' }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'failed', reason: "Couldn't check. Try again later." })
    await main.testHooks.runCheck(false)
    expect(main.testHooks.getState().kind).toBe('idle')
  })

  it('a wrong hash is refused and nothing is saved', async () => {
    main.testHooks.setFetch(fakeGitHub({ wrongHash: true }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toMatchObject({ kind: 'failed' })
    expect((main.testHooks.getState() as { reason: string }).reason).toContain("didn't match its checksum")
    expect(await savedFiles()).toEqual([])
  })

  it('a half download is refused and nothing is saved', async () => {
    main.testHooks.setFetch(fakeGitHub({ half: true }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toMatchObject({ kind: 'failed' })
    expect(await savedFiles()).toEqual([])
  })

  it('a redirect to another host is refused', async () => {
    main.testHooks.setFetch(fakeGitHub({ redirectTo: 'https://evil.example/app.zip' }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toMatchObject({ kind: 'failed' })
    expect(calls.some((u) => u.startsWith('https://evil.example'))).toBe(false)
    expect(await savedFiles()).toEqual([])
  })

  it('a slow download gives up and keeps nothing', async () => {
    main.testHooks.setStallMs(200)
    main.testHooks.setFetch(fakeGitHub({ hang: true }))
    await main.testHooks.runCheck(true)
    main.testHooks.setStallMs(null)
    expect(main.testHooks.getState()).toMatchObject({ kind: 'failed' })
    expect(await savedFiles()).toEqual([])
  })

  it('no file for this system is said plainly, with the project page', async () => {
    main.testHooks.setFetch(fakeGitHub({ noFile: true }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'no-file', version: '9.9.9', page: 'https://github.com/go2max/rk3326-studio/releases/latest' })
  })

  it('a release with no checksum list is refused', async () => {
    main.testHooks.setFetch(fakeGitHub({ noSums: true }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toMatchObject({ kind: 'failed' })
    expect(await savedFiles()).toEqual([])
  })

  it('offline gives a plain failure on a manual check and nothing on an automatic one', async () => {
    main.testHooks.setFetch(() => Promise.reject(new TypeError('offline')))
    await main.testHooks.runCheck(false)
    expect(main.testHooks.getState().kind).toBe('idle')
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState().kind).toBe('failed')
  })

  it('switched off, no request is sent at all', async () => {
    await main.setUpdateEnabled(false)
    main.testHooks.setFetch(fakeGitHub())
    await main.testHooks.runCheck(false)
    expect(calls).toEqual([])
    expect(main.currentState()).toEqual({ kind: 'off' })
    expect(await main.checkNow()).toEqual({ kind: 'off' })
    expect(calls).toEqual([])
    await main.setUpdateEnabled(true)
  })

  it('a busy computer: nothing is downloaded and the check waits', async () => {
    main.testHooks.setFree(() => false)
    main.testHooks.setFetch(fakeGitHub())
    await main.testHooks.runCheck(false)
    expect(calls).toEqual([])
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'waiting' })
    expect(await savedFiles()).toEqual([])
  })

  it('busy after the download: nothing is saved', async () => {
    let answers = 0
    main.testHooks.setFree(() => answers++ === 0)
    main.testHooks.setFetch(fakeGitHub())
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'waiting' })
    expect(await savedFiles()).toEqual([])
  })

  it('a skipped version is not downloaded again', async () => {
    await main.skipUpdate('v9.9.9')
    main.testHooks.setFetch(fakeGitHub())
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'skipped', version: '9.9.9' })
    expect(calls).toEqual([latestApi])
    await main.setUpdateEnabled(true)
  })

  it('a skipped version is only that one: a newer release is offered', async () => {
    await main.skipUpdate('v9.9.8')
    main.testHooks.setFetch(fakeGitHub())
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toMatchObject({ kind: 'ready', version: '9.9.9' })
  })

  it('settings are saved and read back', async () => {
    await main.setUpdateEnabled(false)
    const saved = JSON.parse(await readFile(join(paths.userData, 'app-update.json'), 'utf8'))
    expect(saved.enabled).toBe(false)
    await main.setUpdateEnabled(true)
    expect(JSON.parse(await readFile(join(paths.userData, 'app-update.json'), 'utf8')).enabled).toBe(true)
  })
})
