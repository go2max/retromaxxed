import { mkdtemp, readFile, rename, rm, writeFile, mkdir, readdir } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  canWriteFolder,
  chooseSettingsPlace,
  NOTE_NOT_SAVED,
  NOTE_PER_USER,
  PORTABLE_DATA_FOLDER
} from '../src/core/settings-place'

// Temp folders only. Names are plain, so they are valid on Windows too.
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'settings-place-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('chooseSettingsPlace (fake write checks)', () => {
  it('uses the folder next to a portable app when it can be written', () => {
    const place = chooseSettingsPlace({ portableDir: '/usb/app', perUserDir: '/home/u/data', canWrite: () => true })
    expect(place.kind).toBe('next-to-app')
    expect(place.folder).toBe(join('/usb/app', PORTABLE_DATA_FOLDER))
    expect(place.note).toBeNull()
  })

  it('falls back to the per-user folder and says so when the portable folder cannot be written', () => {
    const place = chooseSettingsPlace({
      portableDir: '/usb/app',
      perUserDir: '/home/u/data',
      canWrite: (folder) => folder === '/home/u/data'
    })
    expect(place).toEqual({ folder: '/home/u/data', kind: 'per-user', note: NOTE_PER_USER })
  })

  it('says settings are not saved when neither folder can be written', () => {
    const place = chooseSettingsPlace({ portableDir: '/usb/app', perUserDir: '/home/u/data', canWrite: () => false })
    expect(place.kind).toBe('not-saved')
    expect(place.note).toBe(NOTE_NOT_SAVED)
  })

  it('stays quiet for an installed copy that can write its folder', () => {
    const place = chooseSettingsPlace({ portableDir: null, perUserDir: '/home/u/data', canWrite: () => true })
    expect(place).toEqual({ folder: '/home/u/data', kind: 'per-user', note: null })
  })

  it('names the not-saved case for an installed copy that cannot write its folder', () => {
    const place = chooseSettingsPlace({ portableDir: null, perUserDir: '/home/u/data', canWrite: () => false })
    expect(place.note).toBe(NOTE_NOT_SAVED)
  })

  it('does not show a folder path in the sentences', () => {
    expect(NOTE_PER_USER).not.toContain('/')
    expect(NOTE_NOT_SAVED).not.toContain('/')
  })
})

describe('canWriteFolder (real temp folders)', () => {
  it('is true for a folder that can be written, and leaves nothing behind', async () => {
    const folder = join(root, 'writable')
    expect(canWriteFolder(folder)).toBe(true)
    expect(await readdir(folder)).toEqual([])
  })

  it('is false when the folder path is blocked by a file (works the same on every system)', async () => {
    const blocker = join(root, 'blocker')
    await writeFile(blocker, 'not a folder')
    expect(canWriteFolder(join(blocker, 'inside'))).toBe(false)
    expect(await readFile(blocker, 'utf8')).toBe('not a folder')
  })
})

describe('moving the portable folder', () => {
  it('finds the same settings after the folder is moved to another place', async () => {
    const before = join(root, 'drive-d', 'RK3326 Studio')
    const after = join(root, 'drive-e', 'RK3326 Studio')
    await mkdir(before, { recursive: true })

    const first = chooseSettingsPlace({ portableDir: before, perUserDir: join(root, 'user'), canWrite: canWriteFolder })
    expect(first.kind).toBe('next-to-app')
    await writeFile(join(first.folder, 'theme.json'), '{"theme":"dark"}')

    await mkdir(join(root, 'drive-e'), { recursive: true })
    await rename(before, after)

    const second = chooseSettingsPlace({ portableDir: after, perUserDir: join(root, 'user'), canWrite: canWriteFolder })
    expect(second.kind).toBe('next-to-app')
    expect(await readFile(join(second.folder, 'theme.json'), 'utf8')).toBe('{"theme":"dark"}')
  })

  it('uses the fallback when the portable folder is a file, and keeps the app working', async () => {
    const blocker = join(root, 'app-here')
    writeFileSync(blocker, 'x')
    const place = chooseSettingsPlace({ portableDir: blocker, perUserDir: join(root, 'user'), canWrite: canWriteFolder })
    expect(place.kind).toBe('per-user')
    expect(place.note).toBe(NOTE_PER_USER)
  })
})
