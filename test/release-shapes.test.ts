import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { groupImages, lookupLatest, parseRelease, readLimited, type ReleaseFile } from '../src/core/release-lookup'
import type { Reply, Transport } from '../src/core/system-download'
import { readHandheld } from '../src/core/handheld-match'
import type { HandheldPattern } from '../src/core/systems'

const OWNER = 'christianhaitian'
const REPO = 'dArkOS'
const DL = `https://github.com/${OWNER}/${REPO}/releases/download/v11172026/`
const sig = () => new AbortController().signal
const sha = (t: string) => createHash('sha256').update(t).digest('hex')
const RG351: HandheldPattern = { match: 'RG351MP', chip: 'rk3326', source: 'https://github.com/christianhaitian/dArkOS/blob/master/build_rg351mp.sh' }

/** Shape 1: a real-shaped release: twelve images, each split in two, every part with its own digest. */
function splitRelease(names: string[]) {
  const assets: object[] = []
  for (const base of names) {
    for (const n of [1, 2]) {
      const name = `${base}.7z.00${n}`
      assets.push({ name, browser_download_url: DL + name, size: 2044723200, updated_at: '2026-11-18T10:00:00Z', digest: `sha256:${sha(name)}` })
    }
  }
  return { tag_name: 'v11172026', published_at: '2026-11-17T00:00:00Z', assets }
}

/** Shape 2: a release of RG351MP-style names mixed with a name whose handheld is not in the list. */
const RG351_BASES = ['dArkOS_RG351MP_trixie_11182026.img', 'dArkOS_RG353M_trixie_11182026.img']

describe('shape 1: split images, one digest per part', () => {
  it('twelve images, each in two parts, are twelve items with their parts in order and per-part digests', () => {
    const bases = Array.from({ length: 12 }, (_, i) => `dArkOS_RG351MP_trixie_${String(i + 1).padStart(2, '0')}.img.7z`)
    const parsed = parseRelease(splitRelease(bases), { owner: OWNER, repo: REPO })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.items).toHaveLength(12)
    for (const item of parsed.items) {
      expect(item.parts.map((p) => p.name)).toEqual([`${item.label}.001`, `${item.label}.002`])
      expect(item.parts.every((p) => /^[0-9a-f]{64}$/.test(p.sha256 ?? ''))).toBe(true)
      expect(item.sha256).toBeNull()
      expect(item.broken).toBe(false)
      expect(item.size).toBe(2 * 2044723200)
    }
  })

  it('a part whose digest is missing or malformed is listed as having none, never as checked', () => {
    const rel = splitRelease(['dArkOS_RG351MP_x.img.7z'])
    ;(rel.assets[1] as { digest: unknown }).digest = 'md5:abc'
    const parsed = parseRelease(rel, { owner: OWNER, repo: REPO })
    if (!parsed.ok) throw new Error('parse failed')
    expect(parsed.items[0]!.parts[0]!.sha256).not.toBeNull()
    expect(parsed.items[0]!.parts[1]!.sha256).toBeNull()
  })
})

describe('shape 2: RG351MP-style names, and names the list does not know', () => {
  it('a listed RK3326 name is shown as RK3326; a name not in the list is unknown, never guessed', () => {
    expect(readHandheld(RG351_BASES[0]!, [RG351]).group).toBe('rk3326')
    expect(readHandheld(RG351_BASES[1]!, [RG351])).toEqual({ group: 'unknown', match: null, chip: null, source: null })
  })

  it('a listed name for another chip is "other-chip", with the chip and source it came with', () => {
    const rk3566: HandheldPattern = { match: 'RG353M', chip: 'rk3566', source: 'https://github.com/example/x/blob/main/build.sh' }
    expect(readHandheld(RG351_BASES[1]!, [RG351, rk3566])).toMatchObject({ group: 'other-chip', match: 'RG353M', chip: 'rk3566' })
  })

  it('a name that is part of a longer word or number is not matched', () => {
    expect(readHandheld('dArkOS_RG351MPX_trixie.img.7z', [RG351]).group).toBe('unknown')
    expect(readHandheld('dArkOS_RG3510MP_trixie.img.7z', [RG351]).group).toBe('unknown')
  })

  it('two listed names for different chips in one file name are unknown, not picked', () => {
    const rk3566: HandheldPattern = { match: 'RG353M', chip: 'rk3566', source: 'https://github.com/example/x/blob/main/b.sh' }
    expect(readHandheld('RG351MP_and_RG353M.img', [RG351, rk3566]).group).toBe('unknown')
  })

  it('an image grouped from RG351MP-style names keeps the name it came from', () => {
    const files: ReleaseFile[] = RG351_BASES.map((b) => ({ name: b, url: DL + b, size: 10, date: '2026-11-18', sha256: null }))
    const items = groupImages(files, [])
    expect(items.map((i) => i.label).sort()).toEqual([...RG351_BASES].sort())
  })
})

describe('shape 3: no files in the release', () => {
  it('an empty asset list is a good answer with noFiles set, not an error', async () => {
    const parsed = parseRelease({ tag_name: 'v1', published_at: '2026-01-01T00:00:00Z', assets: [] }, { owner: OWNER, repo: REPO })
    expect(parsed).toEqual({ ok: true, tag: 'v1', items: [], noFiles: true })
    const body = JSON.stringify({ tag_name: 'v1', assets: [] })
    const t: Transport = async () => ({ status: 200, header: () => null, body: (async function* () { yield new TextEncoder().encode(body) })(), discard: () => undefined })
    expect(await lookupLatest(t, `https://github.com/${OWNER}/${REPO}/releases`, sig())).toEqual({ ok: true, tag: 'v1', items: [], noFiles: true })
  })

  it('links in the release text are never taken: only the release files are read', () => {
    const parsed = parseRelease({ tag_name: 'v1', body: 'Files at https://mega.nz/file/abc and https://drive.google.com/x', assets: [] }, { owner: OWNER, repo: REPO })
    expect(parsed).toEqual({ ok: true, tag: 'v1', items: [], noFiles: true })
  })
})

describe('reading the answer body', () => {
  it('a letter split across two chunks is read whole', async () => {
    const bytes = new TextEncoder().encode('{"name":"Ünïcode-ö"}')
    const cut = bytes.indexOf(0xc3) + 1 // between the two bytes of "Ü"
    const reply: Reply = {
      status: 200,
      header: () => null,
      body: (async function* () {
        yield bytes.subarray(0, cut)
        yield bytes.subarray(cut)
      })(),
      discard: () => undefined
    }
    expect(await readLimited(reply, 1000)).toBe('{"name":"Ünïcode-ö"}')
  })
})
