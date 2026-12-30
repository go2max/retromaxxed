import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_UPDATE_SETTINGS,
  isAllowedUrl,
  isNewer,
  parseRelease,
  parseVersion,
  readChecked,
  readUpdateSettings,
  RELEASES_PAGE,
  type FetchLike
} from '../src/core/app-update'

// The main-process part needs Electron and electron-updater. Both are replaced here.
const hoisted = vi.hoisted(() => ({ handlers: new Map<string, (...a: unknown[]) => unknown>(),
  userData: '',
  openExternal: null as null | ((url: string) => Promise<void>),
  fakeUpdater: null as null | Record<string, unknown>
}))
vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.1.0',
    getPath: (name: string) => (name === 'exe' ? '/nowhere/RetroMaxxed' : hoisted.userData),
    on: () => undefined
  },
  net: { fetch: () => Promise.reject(new Error('the real network is not used in tests')) },
  shell: { openExternal: (url: string) => (hoisted.openExternal ? hoisted.openExternal(url) : Promise.resolve()) },
  ipcMain: { handle: (name: string, run: (...a: unknown[]) => unknown) => void hoisted.handlers.set(name, run) }
}))
// Shaped like the real package: CommonJS, so everything is on the default export and nothing is a named one.
vi.mock('electron-updater', () => ({
  default: {
    get autoUpdater() {
      return hoisted.fakeUpdater
    }
  }
}))

const main = await import('../src/main/app-update')

/** A stand-in for electron-updater: records calls and lets the test fire its events. */
function fakeUpdaterObject() {
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const calls: string[] = []
  const object = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: true,
    allowPrerelease: true,
    calls,
    emit: (event: string) => listeners.get(event)?.(),
    on: (event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, listener)
      return object
    },
    checkForUpdates: async () => {
      calls.push('checkForUpdates')
      return null
    },
    downloadUpdate: async () => {
      calls.push('downloadUpdate')
      return []
    },
    install: (isSilent?: boolean, isForceRunAfter?: boolean) => {
      calls.push(`install ${isSilent} ${isForceRunAfter}`)
      return true
    },
    quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => {
      calls.push(`quitAndInstall ${isSilent} ${isForceRunAfter}`)
    }
  }
  return object
}

describe('version and release rules', () => {
  it('reads plain versions only, and offers only a higher one', () => {
    expect(parseVersion('v1.2.3')).toEqual([1, 2, 3])
    for (const bad of ['v1.2.3-beta.1', 'v1.2', '01.2.3', 'v1.2.3 ', 'latest', '', null, 7]) expect(parseVersion(bad)).toBeNull()
    expect(isNewer([0, 2, 0], [0, 1, 9])).toBe(true)
    expect(isNewer([0, 1, 0], [0, 1, 0])).toBe(false)
    expect(isNewer([0, 0, 9], [0, 1, 0])).toBe(false)
  })

  it('refuses drafts, pre-releases and broken JSON', () => {
    const good = { tag_name: 'v1.0.0', draft: false, prerelease: false }
    expect(parseRelease(good)).toMatchObject({ ok: true })
    expect(parseRelease({ ...good, draft: true })).toEqual({ ok: false, reason: 'not-a-release' })
    expect(parseRelease({ ...good, prerelease: true })).toEqual({ ok: false, reason: 'not-a-release' })
    for (const bad of [null, 'text', [], { ...good, tag_name: 'v1.0.0-rc1' }]) {
      expect(parseRelease(bad)).toEqual({ ok: false, reason: 'broken' })
    }
    // A release that does not say whether it is a draft is not taken either.
    expect(parseRelease({ tag_name: 'v1.0.0' })).toEqual({ ok: false, reason: 'not-a-release' })
  })

  it('allows only https addresses on GitHub hosts', () => {
    expect(isAllowedUrl('https://api.github.com/repos/go2max/retromaxxed/releases/latest')).toBe(true)
    for (const bad of ['http://github.com/x', 'https://example.com/x', 'https://github.com.evil.example/x', 'https://user:pass@github.com/x', 'https://github.com:8443/x']) {
      expect(isAllowedUrl(bad)).toBe(false)
    }
  })

  it('reads settings: on by default, a damaged file gives the defaults', () => {
    expect(readUpdateSettings(null)).toEqual(DEFAULT_UPDATE_SETTINGS)
    expect(readUpdateSettings({ enabled: false, skipped: 'v9.0.0' })).toEqual({ enabled: false, skipped: '9.0.0' })
    expect(readUpdateSettings({ enabled: 'no', skipped: 'latest' })).toEqual({ enabled: true, skipped: null })
  })
})

describe('reading an answer', () => {
  const limits = { maxBytes: 100, stallMs: 200, overallMs: 2000 }
  const url = 'https://api.github.com/repos/go2max/retromaxxed/releases/latest'
  const fetchThat =
    (handler: (u: string) => Response | Promise<Response> | Error): FetchLike =>
    (u) => {
      const answer = handler(u)
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
    }

  it('takes the bytes of a normal answer', async () => {
    const bytes = await readChecked(fetchThat(() => new Response('hello', { status: 200 })), url, limits)
    expect(new TextDecoder().decode(bytes)).toBe('hello')
  })

  it('refuses a redirect, both as a 3xx answer and as Electron rejects it', async () => {
    await expect(readChecked(fetchThat(() => new Response(null, { status: 302, headers: { location: 'https://github.com/x' } })), url, limits)).rejects.toMatchObject({ problem: 'redirects' })
    await expect(readChecked(fetchThat(() => new TypeError("Attempted to redirect, but redirect policy was 'error'")), url, limits)).rejects.toMatchObject({ problem: 'redirects' })
  })

  it('refuses an address on another host before any request', async () => {
    let asked = false
    await expect(
      readChecked(
        fetchThat(() => {
          asked = true
          return new Response('x', { status: 200 })
        }),
        'https://evil.example/latest',
        limits
      )
    ).rejects.toMatchObject({ problem: 'host' })
    expect(asked).toBe(false)
  })

  it('reports no release yet (404) as not-found, and errors and offline as http', async () => {
    await expect(readChecked(fetchThat(() => new Response('no', { status: 404 })), url, limits)).rejects.toMatchObject({ problem: 'not-found' })
    await expect(readChecked(fetchThat(() => new Response('no', { status: 500 })), url, limits)).rejects.toMatchObject({ problem: 'http' })
    await expect(readChecked(fetchThat(() => new TypeError('offline')), url, limits)).rejects.toMatchObject({ problem: 'http' })
  })

  it('refuses an answer over the size limit, declared or not', async () => {
    await expect(readChecked(fetchThat(() => new Response('x', { status: 200, headers: { 'content-length': '5000' } })), url, limits)).rejects.toMatchObject({ problem: 'too-large' })
    await expect(readChecked(fetchThat(() => new Response('y'.repeat(300), { status: 200 })), url, limits)).rejects.toMatchObject({ problem: 'too-large' })
  })

  it('gives up on a body that goes quiet', async () => {
    const quiet: FetchLike = (_u, init) =>
      Promise.resolve(new Response(new ReadableStream({ start: (c) => init.signal.addEventListener('abort', () => c.error(new Error('aborted'))) }), { status: 200 }))
    await expect(readChecked(quiet, url, limits)).rejects.toMatchObject({ problem: 'stalled' })
  })
})

describe('the check, against a fake GitHub', () => {
  const latestApi = 'https://api.github.com/repos/go2max/retromaxxed/releases/latest'
  let calls: string[] = []
  let userData = ''
  let opened: string[] = []

  /** Answers the latest-release address only. The release JSON is what the scenario says. */
  function fakeGitHub(answer: { json?: string; status?: number; offline?: boolean }): FetchLike {
    return (url) => {
      calls.push(url)
      if (answer.offline) return Promise.reject(new TypeError('offline'))
      if (url !== latestApi) return Promise.resolve(new Response('missing', { status: 404 }))
      return Promise.resolve(new Response(answer.json ?? '{}', { status: answer.status ?? 200 }))
    }
  }
  const release = (tag: string, extra: Record<string, unknown> = {}) => JSON.stringify({ tag_name: tag, draft: false, prerelease: false, assets: [], ...extra })

  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), 'rk3326-upd-'))
    hoisted.userData = userData
    hoisted.openExternal = async (u) => {
      opened.push(u)
    }
    calls = []
    opened = []
    main.testHooks.reset()
    main.testHooks.setSettings({ ...DEFAULT_UPDATE_SETTINGS })
    main.testHooks.setFree(() => true)
    main.testHooks.setUpdater(null, false)
    main.testHooks.setStallMs(null)
  })

  afterEach(async () => {
    main.testHooks.setUpdater(null, false)
    await rm(userData, { recursive: true, force: true })
  })

  it('a newer release, on a Mac or a portable copy, is only shown: nothing is downloaded', async () => {
    main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'available', version: '9.9.9', inPlace: false })
    expect(calls).toEqual([latestApi])
  })

  it('the three starts in a row each show the same line, and nothing is written', async () => {
    main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
    for (let start = 1; start <= 3; start++) {
      main.testHooks.reset()
      await main.testHooks.runCheck(false)
      expect(main.testHooks.getState()).toEqual({ kind: 'available', version: '9.9.9', inPlace: false })
    }
    expect(calls).toHaveLength(3)
    expect((await readdir(userData)).sort()).toEqual([])
  })

  it('the same or an older version says the newest is in use', async () => {
    for (const tag of ['v0.1.0', 'v0.0.9']) {
      main.testHooks.setFetch(fakeGitHub({ json: release(tag) }))
      await main.testHooks.runCheck(true)
      expect(main.testHooks.getState()).toEqual({ kind: 'current' })
    }
  })

  it('a draft or pre-release is never offered', async () => {
    main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9', { draft: true }) }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'current' })
    main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9', { prerelease: true }) }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'current' })
  })

  it('no release yet says so in words', async () => {
    main.testHooks.setFetch(fakeGitHub({ status: 404 }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'none-published' })
  })

  it('broken JSON is shown to a person who asked, and stays quiet on start', async () => {
    main.testHooks.setFetch(fakeGitHub({ json: '{ not json' }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'failed', reason: "Couldn't check. Try again later." })
    await main.testHooks.runCheck(false)
    expect(main.testHooks.getState()).toEqual({ kind: 'idle' })
  })

  it('offline: a plain line on a manual check, nothing on the start check', async () => {
    main.testHooks.setFetch(fakeGitHub({ offline: true }))
    await main.testHooks.runCheck(false)
    expect(main.testHooks.getState()).toEqual({ kind: 'idle' })
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState().kind).toBe('failed')
  })

  it('switched off, the start check sends nothing; Check for updates still works', async () => {
    main.testHooks.setSettings({ enabled: false, skipped: null })
    main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
    await main.testHooks.runCheck(false)
    expect(calls).toEqual([])
    expect(main.currentState()).toEqual({ kind: 'idle' })
    const answer = await main.checkNow()
    expect(calls).toEqual([latestApi])
    expect(answer).toEqual({ kind: 'available', version: '9.9.9', inPlace: false })
  })

  it('a skipped version is not offered again, and only that one', async () => {
    await main.skipUpdate('v9.9.9')
    main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'skipped', version: '9.9.9' })
    main.testHooks.setFetch(fakeGitHub({ json: release('v10.0.0') }))
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'available', version: '10.0.0', inPlace: false })
  })

  it('busy: the start check sends no request and waits; the button says so', async () => {
    main.testHooks.setFree(() => false)
    main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
    await main.testHooks.runCheck(false)
    expect(calls).toEqual([])
    await main.testHooks.runCheck(true)
    expect(main.testHooks.getState()).toEqual({ kind: 'waiting' })
  })

  it('"Open on GitHub" opens only the fixed releases page', async () => {
    await main.openReleasesPage()
    expect(opened).toEqual([RELEASES_PAGE])
  })

  describe('in place (installed Windows or a writable AppImage)', () => {
    it('a found update is only shown: nothing is checked, downloaded or installed until the person presses', async () => {
      const fake = fakeUpdaterObject()
      main.testHooks.setUpdater(fake as never, true)
      main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
      await main.testHooks.runCheck(true)
      expect(main.testHooks.getState()).toEqual({ kind: 'available', version: '9.9.9', inPlace: true })
      expect(fake.calls).toEqual([])
      fake.emit('update-available')
      expect(fake.calls).toEqual([])
      expect(main.testHooks.getState()).toEqual({ kind: 'available', version: '9.9.9', inPlace: true })
    })

    it('"Install when I close the app" is the one press: then it checks, downloads and reports ready', async () => {
      const fake = fakeUpdaterObject()
      main.testHooks.setUpdater(fake as never, true)
      main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
      await main.testHooks.runCheck(true)
      await main.startInstallOnClose()
      expect(fake.calls).toEqual(['checkForUpdates'])
      fake.emit('update-available')
      await vi.waitFor(() => expect(fake.calls).toEqual(['checkForUpdates', 'downloadUpdate']))
      fake.emit('update-downloaded')
      expect(main.testHooks.getState()).toEqual({ kind: 'ready', version: '9.9.9', busy: false })
    })

    it('a newer check does not replace a downloaded update, and sends no request', async () => {
      const fake = fakeUpdaterObject()
      main.testHooks.setUpdater(fake as never, true)
      main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
      await main.testHooks.runCheck(true)
      await main.startInstallOnClose()
      fake.emit('update-available')
      await vi.waitFor(() => expect(fake.calls).toContain('downloadUpdate'))
      fake.emit('update-downloaded')
      calls = []
      await main.testHooks.runCheck(true)
      expect(calls).toEqual([])
      expect(main.testHooks.getState().kind).toBe('ready')
    })

    it('Restart now installs only while the app is free', async () => {
      const fake = fakeUpdaterObject()
      main.testHooks.setUpdater(fake as never, true)
      main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
      await main.testHooks.runCheck(true)
      await main.startInstallOnClose()
      fake.emit('update-available')
      await vi.waitFor(() => expect(fake.calls).toContain('downloadUpdate'))
      fake.emit('update-downloaded')
      main.testHooks.setFree(() => false)
      expect(main.restartNow()).toEqual({ kind: 'ready', version: '9.9.9', busy: true })
      expect(fake.calls.filter((c) => c.startsWith('quitAndInstall'))).toEqual([])
      main.testHooks.setFree(() => true)
      main.restartNow()
      expect(fake.calls).toContain('quitAndInstall false true')
    })

    it('a quit during a card job cannot start the installer; a free quit installs once', async () => {
      const fake = fakeUpdaterObject()
      main.testHooks.setUpdater(fake as never, true)
      main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
      await main.testHooks.runCheck(true)
      await main.startInstallOnClose()
      fake.emit('update-available')
      await vi.waitFor(() => expect(fake.calls).toContain('downloadUpdate'))
      fake.emit('update-downloaded')

      main.testHooks.setFree(() => false)
      main.onAppQuit(0)
      expect(fake.calls.filter((c) => c.startsWith('install'))).toEqual([])

      main.testHooks.setFree(() => true)
      main.onAppQuit(1)
      expect(fake.calls.filter((c) => c.startsWith('install'))).toEqual([])
      main.onAppQuit(0)
      main.onAppQuit(0)
      expect(fake.calls.filter((c) => c.startsWith('install'))).toEqual(['install true false'])
    })

    it('a download problem shows a plain line and keeps the copy working', async () => {
      const fake = fakeUpdaterObject()
      main.testHooks.setUpdater(fake as never, true)
      main.testHooks.setFetch(fakeGitHub({ json: release('v9.9.9') }))
      await main.testHooks.runCheck(true)
      await main.startInstallOnClose()
      fake.emit('error')
      expect(main.testHooks.getState()).toEqual({ kind: 'failed', reason: "Couldn't update just now. The copy you have keeps working." })
    })

    it.skipIf(process.platform !== 'linux')('the updater is set up to never downgrade, take pre-releases or install by itself', async () => {
      const appImage = join(userData, 'RetroMaxxed.AppImage')
      await writeFile(appImage, 'x')
      await chmod(appImage, 0o755)
      const previous = process.env['APPIMAGE']
      process.env['APPIMAGE'] = appImage
      const fake = fakeUpdaterObject()
      hoisted.fakeUpdater = fake
      try {
        await writeFile(join(userData, 'app-update.json'), JSON.stringify({ enabled: false, skipped: null }), 'utf8')
        await main.startUpdateChecks(() => true)
        expect(fake.autoDownload).toBe(false)
        expect(fake.autoInstallOnAppQuit).toBe(false)
        expect(fake.allowDowngrade).toBe(false)
        expect(fake.allowPrerelease).toBe(false)
      } finally {
        hoisted.fakeUpdater = null
        if (previous === undefined) delete process.env['APPIMAGE']
        else process.env['APPIMAGE'] = previous
      }
    })
  })

  it('a check by hand with the start check off leaves the switch off', async () => {
    main.registerUpdateHandlers()
    const call = (name: string, ...args: unknown[]) => hoisted.handlers.get(name)!({}, ...args) as Promise<{ kind: string; onStart: boolean }>
    expect((await call('update:set-enabled', false)).onStart).toBe(false)
    const checked = await call('update:check')
    // The words now tell about the check. The switch has its own answer.
    expect(checked.kind).not.toBe('off')
    expect(checked.onStart).toBe(false)
    expect((await call('update:get')).onStart).toBe(false)
    expect((await call('update:set-enabled', true)).onStart).toBe(true)
  })

  it('settings are saved and read back', async () => {
    await main.setUpdateEnabled(false)
    expect(JSON.parse(await readFile(join(userData, 'app-update.json'), 'utf8')).enabled).toBe(false)
    await main.setUpdateEnabled(true)
    expect(JSON.parse(await readFile(join(userData, 'app-update.json'), 'utf8')).enabled).toBe(true)
  })
})
