import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SafeFilesService, type KeyStore } from '../src/main/safe-files-service'

const keyStore: KeyStore = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s, 'utf8'),
  decryptString: (b) => b.toString('utf8'),
}

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'safe-files-queue-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const service = (file: string) => new SafeFilesService({ file, keyStore, base: 'http://127.0.0.1:9', now: () => Date.parse('2026-06-10T12:00:00') })

describe('the VirusTotal queue file is never written over when it cannot be read', () => {
  it('a damaged file is set aside with its bytes, not overwritten; the page is told', async () => {
    const file = join(dir, 'safe-files.json')
    const damaged = '{"consent": true, "keyBase64": "c2VjcmV0", "entries": {'
    await writeFile(file, damaged, 'utf8')

    const s = service(file)
    await s.giveConsent()

    const names = await readdir(dir)
    const aside = names.filter((n) => n.startsWith('safe-files.json.damaged-'))
    expect(aside).toHaveLength(1)
    expect(await readFile(join(dir, aside[0]!), 'utf8')).toBe(damaged)
    expect(await s.setAsideNote()).toContain(aside[0]!)
  })

  it('a file that cannot be read is left alone: no write, and saving a key says why', async () => {
    const file = join(dir, 'safe-files.json')
    // A folder where the file should be: reading it fails, and it must not be replaced.
    await mkdir(file)
    const s = service(file)
    const result = await s.saveKey('TEST-KEY-do-not-leak')
    expect(result).toEqual({ ok: false, reason: 'unreadable' })
    expect((await readdir(dir))).toEqual(['safe-files.json'])
  })

  it('a missing file is the one case that starts a fresh queue', async () => {
    const file = join(dir, 'safe-files.json')
    const s = service(file)
    const result = await s.saveKey('TEST-KEY-ok')
    expect(result).toEqual({ ok: true })
    expect(await s.hasKey()).toBe(true)
  })
})
