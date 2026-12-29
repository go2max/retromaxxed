import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// Hooks the tests switch on for one case. Off (null) means the real call is used.
const hooks = vi.hoisted(() => ({
  battery: null as boolean | null,
  statfs: null as null | ((p: string) => Promise<unknown>),
  access: null as null | ((p: string, mode?: number) => Promise<void>),
  sevenZip: null as string | null,
  stat: null as null | ((p: string) => Promise<unknown> | null)
}))

vi.mock('electron', () => ({
  powerMonitor: {
    isOnBatteryPower: () => {
      if (hooks.battery === null) throw new Error('no power info')
      return hooks.battery
    }
  }
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    statfs: (p: string, ...rest: []) => (hooks.statfs ? hooks.statfs(p) : real.statfs(p, ...rest)),
    access: (p: string, mode?: number) => (hooks.access ? hooks.access(p, mode) : real.access(p, mode)),
    stat: (p: string, ...rest: []) => {
      const fake = hooks.stat?.(p)
      return fake ? fake : real.stat(p, ...rest)
    }
  }
})

vi.mock('../src/core/os-image', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/core/os-image')>()
  return { ...real, defaultSevenZipPath: () => hooks.sevenZip ?? real.defaultSevenZipPath() }
})

import { ESTIMATE_SYSTEM_BYTES } from '../src/core/computer-check'
import { checkThisComputer, lookFolder, lookPower, lookUnpacker, lookUsedGames } from '../src/main/computer-check'
import { defaultSevenZipPath } from '../src/core/os-image'

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-computer-check-'))
  await mkdir(join(root, 'copy'))
  await mkdir(join(root, 'work'))
})
afterAll(async () => {
  hooks.battery = null
  hooks.statfs = null
  hooks.access = null
  hooks.sevenZip = null
  hooks.stat = null
  await rm(root, { recursive: true, force: true })
})

const baseInputs = (over: Partial<Parameters<typeof checkThisComputer>[0]> = {}) => ({
  copyFolder: join(root, 'copy'),
  copyDone: false,
  copyPlanned: 1024,
  usedGames: async () => null,
  downloadFolder: join(root, 'copy'),
  unpackFolder: join(root, 'work'),
  imageHere: false,
  ...over
})

describe('real folders on this computer', () => {
  it('folders on the same disk become one disk row, counted once', async () => {
    const r = await checkThisComputer(baseInputs())
    expect(r.disks).toHaveLength(1)
    expect(r.disks[0]!.purposes.sort()).toEqual(['copy', 'download', 'unpack'])
  })

  it('does not create the folder it looks at', async () => {
    const missing = join(root, 'not-made-yet', 'deeper')
    const f = await lookFolder('download', missing)
    expect(f.chosen).toBe(true)
    expect(f.disk).not.toBeNull()
    expect(existsSync(missing)).toBe(false)
  })

  it('a folder that is not writable needs attention', async () => {
    hooks.access = async () => {
      const e = new Error('denied') as NodeJS.ErrnoException
      e.code = 'EACCES'
      throw e
    }
    const f = await lookFolder('unpack', join(root, 'work'))
    hooks.access = null
    expect(f.writable).toBe(false)
  })

  it('a folder whose access check fails for some other reason is "couldn\'t tell"', async () => {
    hooks.access = async () => {
      throw Object.assign(new Error('odd'), { code: 'EIO' })
    }
    const f = await lookFolder('unpack', join(root, 'work'))
    hooks.access = null
    expect(f.writable).toBeNull()
  })

  it('statfs failing gives "couldn\'t tell" for the space, never "fine"', async () => {
    hooks.statfs = async () => {
      throw new Error('statfs failed')
    }
    const r = await checkThisComputer(baseInputs())
    hooks.statfs = null
    expect(r.disks[0]!.free).toBeNull()
    expect(r.disks[0]!.state).toBe('unknown')
  })

  it('a look that never answers is "couldn\'t tell" after its time limit', async () => {
    hooks.statfs = () => new Promise(() => {})
    const started = Date.now()
    const f = await lookFolder('download', join(root, 'copy'))
    hooks.statfs = null
    expect(f.freeBytes).toBeNull()
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('two folders that are on different disks are counted separately', async () => {
    const otherDisk = join(root, 'other-disk')
    await mkdir(otherDisk)
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    hooks.stat = (p: string) => (p.startsWith(otherDisk) ? real.stat(p).then((st) => Object.assign(st, { dev: st.dev + 1 })) : null)
    const r = await checkThisComputer(baseInputs({ downloadFolder: otherDisk }))
    hooks.stat = null
    expect(r.disks).toHaveLength(2)
  })

  it('a system that is not chosen yet is an estimate, and never blocks', async () => {
    const r = await checkThisComputer(baseInputs({ copyPlanned: null, usedGames: async () => null }))
    expect(r.blocked.filter((b) => b.step === 3)).toEqual([])
    expect(ESTIMATE_SYSTEM_BYTES).toBeGreaterThan(0)
  })
})

describe('battery', () => {
  it('on battery, asks to plug in', () => {
    hooks.battery = true
    expect(lookPower()).toBe('battery')
    hooks.battery = null
  })

  it('a desktop, never on battery, is not asked', () => {
    hooks.battery = false
    expect(lookPower()).toBe('mains')
    hooks.battery = null
  })

  it('no power reading gives null, which is "couldn\'t tell"', () => {
    expect(lookPower()).toBeNull()
  })
})

describe('the unpacker', () => {
  // A stand-in file. Its contents don't matter: the runner is a pretend program, so this works on every system.
  const stand = async (name: string, executable: boolean) => {
    const file = join(root, name)
    await writeFile(file, 'stand-in')
    await chmod(file, executable ? 0o755 : 0o644)
    return file
  }

  it('starts when the runner says it started', async () => {
    const u = await lookUnpacker({ path: await stand('ok-7za', true), run: async () => true })
    expect(u).toEqual({ found: true, starts: true })
  })

  it('does not start when the runner exits with an error', async () => {
    const u = await lookUnpacker({ path: await stand('err-7za', true), run: async () => false })
    expect(u).toEqual({ found: true, starts: false })
  })

  it('is "couldn\'t tell" when the runner never answers', async () => {
    const u = await lookUnpacker({ path: await stand('slow-7za', true), run: async () => null })
    expect(u).toEqual({ found: true, starts: null })
  })

  it('a missing unpacker is reported as missing and is not run', async () => {
    let ran = false
    const u = await lookUnpacker({ path: join(root, 'no-such-7za'), run: async () => ((ran = true), true) })
    expect(u.found).toBe(false)
    expect(ran).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('a program without the execute bit is set up by the app, so it is fine, and nothing is copied', async () => {
    const plain = await stand('plain-7za', false)
    let ran = false
    const u = await lookUnpacker({ path: plain, run: async () => ((ran = true), true) })
    expect(u.found).toBe(true)
    expect(u.setup).toBe(true)
    expect(ran).toBe(false)
  })

  it('the real bundled 7za starts, on every system (a copy is made in the test folder when the bit is missing)', async () => {
    const real = defaultSevenZipPath()
    const testCopy = join(root, basename(real)) // keeps ".exe", which Windows needs
    await copyFile(real, testCopy)
    await chmod(testCopy, 0o755)
    const u = await lookUnpacker({ path: testCopy })
    expect(u.found).toBe(true)
    expect(u.starts).toBe(true)
  }, 60_000)
})

describe('used space on the old card', () => {
  const card = (parts: { label: string; mountPath: string | null }[]) =>
    ({ id: 'x', name: 'x', size: 128e9, partitions: parts.map((p) => ({ ...p, filesystem: null, size: 1e9 })) }) as unknown as import('../src/core/types').Drive

  it('adds the used space of every games partition: blocks minus free, not the card size', async () => {
    hooks.statfs = async () => ({ blocks: 100, bfree: 40, bsize: 1000 })
    const used = await lookUsedGames(card([{ label: 'BOOT', mountPath: '/b' }, { label: 'EASYROMS', mountPath: root }]))
    hooks.statfs = null
    expect(used).toBe(60_000)
  })

  it('is unknown when a games partition cannot be read', async () => {
    hooks.statfs = async () => {
      throw new Error('gone')
    }
    const used = await lookUsedGames(card([{ label: 'EASYROMS', mountPath: root }]))
    hooks.statfs = null
    expect(used).toBeNull()
  })

  it('is unknown when there is no games partition', async () => {
    expect(await lookUsedGames(card([{ label: 'BOOT', mountPath: root }]))).toBeNull()
    expect(await lookUsedGames(null)).toBeNull()
  })
})
