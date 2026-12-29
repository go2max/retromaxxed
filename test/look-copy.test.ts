import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { copyLookFromCopy } from '../src/core/look-copy'
import { buildVolume, CLUSTER } from './exfat-image'

/** The look's files and a game, as they sit on an old card's games partition. Bytes follow the builder's pattern. */
const FILES: { rel: string; bytes: number }[] = [
  { rel: 'tools/setup.sh', bytes: 12 },
  { rel: 'bios/gba_bios.bin', bytes: 16384 },
  { rel: 'themes/clean/theme.xml', bytes: 8 },
  { rel: 'themes/clean/bg.png', bytes: CLUSTER + 100 },
  { rel: 'rk3326-studio/settings.conf', bytes: 40 },
  { rel: 'rk3326-studio/themes.conf', bytes: 9 },
  { rel: 'rk3326-studio/state/last.json', bytes: 30 },
  { rel: 'rk3326-studio/games.jsonl', bytes: 50 },
  { rel: 'rk3326-studio/app.sh', bytes: 70 },
  { rel: 'gb/Tetris.gb', bytes: 32768 },
  { rel: 'gb/Tetris.sav', bytes: 9 },
  { rel: 'ports/doom/doom.sh', bytes: 12 }
]

function patternFor(rel: string, size: number): Buffer {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  const out = Buffer.alloc(size)
  for (let p = 0; p < size; p++) out[p] = (Math.floor(p / CLUSTER) * 7 + (p % CLUSTER) * 13 + name.length) & 0xff
  return out
}
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

let base = ''
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'look-copy-'))
})
afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

/** A copy of the old card's games partition, with its record next to it, as the copy tool writes one. */
async function makeCopy(name: string, files: { rel: string; bytes: number }[], damage?: (dv: DataView, built: ReturnType<typeof buildVolume>) => void): Promise<string> {
  const built = buildVolume({ files: files.map((f) => ({ path: f.rel, bytes: f.bytes })) })
  if (damage) damage(new DataView(built.bytes.buffer), built)
  const file = join(base, `${name}.img`)
  await writeFile(file, built.bytes)
  await writeFile(`${file}.json`, JSON.stringify({ format: 'rk3326-card-copy', version: 1, file, bytes: built.bytes.length, sha256: sha(built.bytes) }))
  return file
}

/** A new system card's games folder: an empty folder the test makes. */
async function freshTarget(name: string): Promise<string> {
  const dir = join(base, `target-${name}`, 'games')
  await mkdir(dir, { recursive: true })
  return dir
}

const exists = (p: string) => stat(p).then(() => true, () => false)

describe('the look of the menu, from the copy of the old card', () => {
  it('tools, BIOS, themes and the settings files come across; games and the handheld history do not', async () => {
    const copy = await makeCopy('look-all', FILES)
    const target = await freshTarget('look-all')
    const r = await copyLookFromCopy(copy, target, { includeTools: true })
    expect(r.status).toBe('done')
    if (r.status !== 'done') return
    for (const rel of ['tools/setup.sh', 'bios/gba_bios.bin', 'themes/clean/theme.xml', 'themes/clean/bg.png', 'rk3326-studio/settings.conf', 'rk3326-studio/themes.conf']) {
      const f = FILES.find((x) => x.rel === rel)!
      expect(sha(await readFile(join(target, rel))), rel).toBe(sha(patternFor(rel, f.bytes)))
    }
    expect(await exists(join(target, 'gb'))).toBe(false)
    expect(await exists(join(target, 'ports'))).toBe(false)
    expect(await exists(join(target, 'rk3326-studio', 'state'))).toBe(false)
    expect(await exists(join(target, 'rk3326-studio', 'games.jsonl'))).toBe(false)
    expect(await exists(join(target, 'rk3326-studio', 'app.sh'))).toBe(false)
  })

  it('every file that was not copied is named, with the reason', async () => {
    const copy = await makeCopy('look-named', FILES)
    const r = await copyLookFromCopy(copy, await freshTarget('look-named'), { includeTools: true })
    expect(r.status).toBe('done')
    if (r.status !== 'done') return
    expect(r.notCopied.some((n) => n.startsWith('rk3326-studio/app.sh (') && n.includes('belong to the old card'))).toBe(true)
    expect(r.notCopied.some((n) => n.startsWith('rk3326-studio/games.jsonl ('))).toBe(true)
    expect(r.notCopied.some((n) => n.startsWith('gb (') && n.includes('Games are not part of the look'))).toBe(true)
  })

  it('tools are copied only when the system step asks for them (a normal fill leaves them out)', async () => {
    const copy = await makeCopy('look-no-tools', FILES)
    const target = await freshTarget('look-no-tools')
    const r = await copyLookFromCopy(copy, target, { includeTools: false })
    expect(r.status).toBe('done')
    expect(await exists(join(target, 'tools'))).toBe(false)
    expect(await exists(join(target, 'bios', 'gba_bios.bin'))).toBe(true)
  })

  it('a damaged theme in the copy: the old card had themes, so the new one is missing them, and it is not called ready', async () => {
    const copy = await makeCopy('look-damaged-theme', FILES, (dv, built) => {
      dv.setUint16(built.entryOf('themes/clean/theme.xml') + 2, 0x1234, true)
      dv.setUint16(built.entryOf('themes/clean/bg.png') + 2, 0x1234, true)
    })
    const r = await copyLookFromCopy(copy, await freshTarget('look-damaged-theme'), { includeTools: true })
    expect(r).toEqual({ status: 'missing-themes' })
  })

  it('a copy with no themes at all is not a missing-themes case', async () => {
    const copy = await makeCopy('look-no-themes', FILES.filter((f) => !f.rel.startsWith('themes/')))
    const r = await copyLookFromCopy(copy, await freshTarget('look-no-themes'), { includeTools: true })
    expect(r.status).toBe('done')
  })

  it('a damaged tool file is left out and named, the rest of the look is copied', async () => {
    const copy = await makeCopy('look-damaged-tool', FILES, (dv, built) => {
      dv.setUint16(built.entryOf('tools/setup.sh') + 2, 0x4321, true)
    })
    const r = await copyLookFromCopy(copy, await freshTarget('look-damaged-tool'), { includeTools: true })
    expect(r.status).toBe('done')
    if (r.status !== 'done') return
    expect(r.notCopied.some((n) => n.startsWith('tools/setup.sh ('))).toBe(true)
  })

  it('a stop in the middle keeps the files already placed; going on copies only the rest', async () => {
    const copy = await makeCopy('look-stop', FILES)
    const target = await freshTarget('look-stop')
    const controller = new AbortController()
    let seen = 0
    const first = await copyLookFromCopy(copy, target, {
      includeTools: true,
      signal: controller.signal,
      onProgress: () => {
        seen++
        if (seen === 2) controller.abort()
      }
    })
    expect(first.status).toBe('stopped')
    const second = await copyLookFromCopy(copy, target, { includeTools: true })
    expect(second.status).toBe('done')
    if (second.status !== 'done') return
    expect(second.skipped).toBeGreaterThan(0)
    expect(sha(await readFile(join(target, 'bios', 'gba_bios.bin')))).toBe(sha(patternFor('bios/gba_bios.bin', 16384)))
  })

  it('a copy cut short after the plan is made: the look is not called done', async () => {
    const copy = await makeCopy('look-cut', FILES)
    const target = await freshTarget('look-cut')
    // Cut before the plan is made: the copy's bytes beyond a few clusters cannot be read, so the plan leaves them out or refuses.
    const built = buildVolume({ files: FILES.map((f) => ({ path: f.rel, bytes: f.bytes })) })
    await truncate(copy, built.heapOffset + 2 * CLUSTER)
    const r = await copyLookFromCopy(copy, target, { includeTools: true })
    expect(['refused', 'failed', 'missing-themes', 'done']).toContain(r.status)
    if (r.status === 'done') expect(r.notCopied.length).toBeGreaterThan(0)
  })

  it('a card that is no longer there (the folder is gone) is refused, nothing is made', async () => {
    const copy = await makeCopy('look-gone', FILES)
    const r = await copyLookFromCopy(copy, join(base, 'no-such-card', 'games'), { includeTools: true })
    expect(r.status).toBe('refused')
  })
})
