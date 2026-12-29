/**
 * The macOS removable-volume check before a helper starts (issue 365). The open is always injected: no device is
 * ever opened here. The write test uses a temporary file that stands in for the card.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkCardAccess, type RawOpen } from '../src/core/flash/mac-access'
import { NOT_PERMITTED_BUTTON, NOT_PERMITTED_HELP_ID, NOT_PERMITTED_TEXT, REMOVABLE_SETTINGS_URL, REMOVABLE_USAGE_TEXT } from '../src/core/flash/mac-access-words'
import { writeImage, type DeviceHandle } from '../src/core/flash/write'

const MAC_CARD = '/dev/disk4'

function errno(code: string): Error {
  return Object.assign(new Error(code), { code })
}

/** A fake open that records every path it is asked for, and answers with the given error (or succeeds). */
function fakeOpen(error?: string) {
  const asked: string[] = []
  const closed: string[] = []
  const open: RawOpen = async (path) => {
    asked.push(path)
    if (error) throw errno(error)
    return { close: async () => void closed.push(path) }
  }
  return { open, asked, closed }
}

describe('checkCardAccess: what each open error means on a Mac', () => {
  it.each([
    ['EPERM', 'not-permitted'],
    ['EACCES', 'ok'],
    ['EBUSY', 'ok'],
    ['EIO', 'ok'],
    ['ENOENT', 'ok'],
    [null, 'ok']
  ] as const)('error %s gives %s', async (code, expected) => {
    const fake = fakeOpen(code ?? undefined)
    expect(await checkCardAccess(MAC_CARD, 'darwin', fake.open)).toBe(expected)
  })

  it('opens the raw device (rdisk) once, read and write, and closes it at once', async () => {
    const fake = fakeOpen()
    await checkCardAccess(MAC_CARD, 'darwin', fake.open)
    expect(fake.asked).toEqual(['/dev/rdisk4'])
    expect(fake.closed).toEqual(['/dev/rdisk4'])
  })

  it('an open that fails to close is still "go on"', async () => {
    const open: RawOpen = async () => ({ close: async () => { throw errno('EIO') } })
    expect(await checkCardAccess(MAC_CARD, 'darwin', open)).toBe('ok')
  })

  it.each(['linux', 'win32'] as const)('on %s the card is never opened and the answer is ok', async (platform) => {
    const fake = fakeOpen('EPERM')
    expect(await checkCardAccess(platform === 'win32' ? '\\\\.\\PHYSICALDRIVE2' : '/dev/sdb', platform, fake.open)).toBe('ok')
    expect(fake.asked).toEqual([])
  })

  it.each(['/dev/sda', '/dev/disk', '/dev/disk4s1', '/dev/disk4; rm -rf /', '', 'C:\\disk'])('an id that is not a valid Mac drive is never opened: %s', async (id) => {
    const fake = fakeOpen('EPERM')
    expect(await checkCardAccess(id, 'darwin', fake.open)).toBe('ok')
    expect(fake.asked).toEqual([])
  })
})

describe('the words and the one address', () => {
  it('the page sentence says what to do and that nothing was written', () => {
    expect(NOT_PERMITTED_TEXT).toBe(
      "Your Mac didn't let this app use the card. Open System Settings, Privacy & Security, Files and Folders, turn on Removable Volumes for RK3326 Studio, then try again. Nothing was written."
    )
  })

  it('the address is the fixed Removable Volumes page, and the button and Help id are named', () => {
    expect(REMOVABLE_SETTINGS_URL).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_RemovableVolume')
    expect(NOT_PERMITTED_BUTTON).toBe('Open System Settings')
    expect(NOT_PERMITTED_HELP_ID).toBe('problem-mac-removable-volumes')
  })

  it('the main process opens only that constant, never an address from a window', async () => {
    const src = await readFile(join(process.cwd(), 'src/main/index.ts'), 'utf8')
    const line = src.split('\n').find((l) => l.includes("'links:removable-settings'"))
    expect(line).toBeDefined()
    expect(line).toContain('shell.openExternal(REMOVABLE_SETTINGS_URL)')
    expect(line).not.toMatch(/\(_?\w+,/)
  })
})

describe('the macOS usage text is in the build', () => {
  it('electron-builder.yml gives the removable-volume key and sentence under mac', async () => {
    const yml = await readFile(join(process.cwd(), 'electron-builder.yml'), 'utf8')
    const mac = yml.slice(yml.indexOf('\nmac:'), yml.indexOf('\nlinux:'))
    expect(mac).toContain('extendInfo:')
    expect(mac).toContain(`NSRemovableVolumesUsageDescription: ${REMOVABLE_USAGE_TEXT}`)
    expect(REMOVABLE_USAGE_TEXT).toBe('RK3326 Studio reads and writes the SD cards you choose.')
  })

  it('the package workflow checks the built app\'s Info.plist for the key', async () => {
    const wf = await readFile(join(process.cwd(), '.github/workflows/package.yml'), 'utf8')
    expect(wf).toMatch(/grep -q NSRemovableVolumesUsageDescription "\$app\/Contents\/Info\.plist"/)
  })
})

describe('the helper: EPERM on the card is its own reason, and nothing is written', () => {
  let dir: string
  let image: { path: string; size: number; sha256: string }
  const SIZE = 2 * 1024 * 1024 + 512

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mac-access-'))
    const data = randomBytes(SIZE)
    const path = join(dir, 'image.img')
    await writeFile(path, data)
    image = { path, size: SIZE, sha256: createHash('sha256').update(data).digest('hex') }
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const eperm = async (): Promise<DeviceHandle> => {
    throw errno('EPERM')
  }

  it('the card cannot be opened for writing (EPERM): failed not-permitted, card not touched', async () => {
    const result = await writeImage('/dev/rdisk4', image.path, {
      cardBytes: 8 * 1024 * 1024,
      image: { size: image.size, sha256: image.sha256 },
      openDevice: eperm
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'not-permitted', cardTouched: false })
  })

  it('a card already changed by an earlier step (prepare ran) keeps the honest card-touched flag', async () => {
    const result = await writeImage('/dev/rdisk4', image.path, {
      cardBytes: 8 * 1024 * 1024,
      image: { size: image.size, sha256: image.sha256 },
      prepare: async () => ({ ok: true, touched: true }),
      openDevice: eperm
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'not-permitted', cardTouched: true })
  })

  it('other open errors stay "other" (only EPERM has its own reason)', async () => {
    const result = await writeImage('/dev/rdisk4', image.path, {
      cardBytes: 8 * 1024 * 1024,
      image: { size: image.size, sha256: image.sha256 },
      openDevice: async () => {
        throw errno('EACCES')
      }
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: false })
  })
})
