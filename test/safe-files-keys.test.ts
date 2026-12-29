import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canProtect, keyStoreFrom, type SafeStorageLike } from '../src/main/safe-files-keys'
import { SafeFilesService } from '../src/main/safe-files-service'

let dir = ''
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'safe-files-keys-'))
})
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

function fakeStorage(over: Partial<SafeStorageLike> = {}): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
    getSelectedStorageBackend: () => 'kwallet6',
    ...over,
  }
}

describe('canProtect', () => {
  it('is true on Windows and macOS when safeStorage is up', () => {
    expect(canProtect(fakeStorage(), 'win32')).toBe(true)
    expect(canProtect(fakeStorage(), 'darwin')).toBe(true)
  })

  it('is false when safeStorage is down', () => {
    expect(canProtect(fakeStorage({ isEncryptionAvailable: () => false }), 'win32')).toBe(false)
  })

  it('is false on Linux with plain-text or unknown backends', () => {
    expect(canProtect(fakeStorage({ getSelectedStorageBackend: () => 'basic_text' }), 'linux')).toBe(false)
    expect(canProtect(fakeStorage({ getSelectedStorageBackend: () => 'unknown' }), 'linux')).toBe(false)
  })

  it('is true on Linux with a real keyring', () => {
    expect(canProtect(fakeStorage({ getSelectedStorageBackend: () => 'gnome_libsecret' }), 'linux')).toBe(true)
  })
})

describe('Safe Files key storage', () => {
  it('refuses to save a key when the system cannot protect it, and writes nothing', async () => {
    const file = join(dir, 'refused.json')
    const svc = new SafeFilesService({ file, keyStore: keyStoreFrom(fakeStorage({ getSelectedStorageBackend: () => 'basic_text' }), 'linux') })
    const r = await svc.saveKey('TEST-KEY-refused-0001')
    expect(r).toEqual({ ok: false, reason: 'no-protection' })
    expect(await svc.hasKey()).toBe(false)
    await expect(readFile(file, 'utf8')).rejects.toThrow()
  })

  it('saves the key encrypted, never in plain text, and removes it on request', async () => {
    const file = join(dir, 'saved.json')
    const svc = new SafeFilesService({ file, keyStore: keyStoreFrom(fakeStorage(), 'win32') })
    expect(await svc.saveKey('TEST-KEY-plain-0002')).toEqual({ ok: true })
    expect(await svc.hasKey()).toBe(true)
    const onDisk = await readFile(file, 'utf8')
    expect(onDisk).not.toContain('TEST-KEY-plain-0002')
    await svc.removeKey()
    expect(await svc.hasKey()).toBe(false)
    expect(await readFile(file, 'utf8')).not.toContain('keyBase64')
  })

  it('refuses an empty key', async () => {
    const svc = new SafeFilesService({ file: join(dir, 'empty.json'), keyStore: keyStoreFrom(fakeStorage(), 'win32') })
    expect(await svc.saveKey('   ')).toEqual({ ok: false, reason: 'empty' })
  })
})

describe('the test-only address', () => {
  it('is used only for a local address in a development run', async () => {
    const { testBaseFrom } = await import('../src/main/safe-files-ipc')
    expect(testBaseFrom({ RK3326_SAFE_FILES_TEST_BASE: 'http://127.0.0.1:8123' }, false)).toBe('http://127.0.0.1:8123')
    expect(testBaseFrom({ RK3326_SAFE_FILES_TEST_BASE: 'http://127.0.0.1:8123' }, true)).toBeUndefined()
    expect(testBaseFrom({ RK3326_SAFE_FILES_TEST_BASE: 'https://www.virustotal.com' }, false)).toBeUndefined()
    expect(testBaseFrom({ RK3326_SAFE_FILES_TEST_BASE: 'http://10.0.0.5:8123' }, false)).toBeUndefined()
    expect(testBaseFrom({}, false)).toBeUndefined()
  })
})
