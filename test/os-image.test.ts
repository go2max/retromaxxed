import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  checkImage,
  compareHash,
  hashFile,
  defaultSevenZipPath,
  normaliseTypedHash,
  parseListing,
  readMbrPartitions,
  isSafeEntryName,
  ToolUnavailableError,
  unpackedPath
} from '../src/core/os-image'
import { SYSTEMS, type SystemEntry } from '../src/core/systems'
import type { ImageCheck, SystemInfo } from '../src/core/move-types'

const IS_WINDOWS = process.platform === 'win32'
const SECTOR = 512
const SIZE = 16384 * SECTOR
/** FAT partition, then a Linux one. Both sit inside the image. */
const LAYOUT = [
  { type: 0x0c, start: 2048, sectors: 4096 },
  { type: 0x83, start: 8192, sectors: 8192 }
]

let root: string
let packer: string
let counter = 0

/** A fresh, empty folder under the test root. */
async function newDir(): Promise<string> {
  const dir = join(root, `case-${counter++}`)
  await mkdir(dir, { recursive: true })
  return dir
}

function buildImage(parts = LAYOUT, size = SIZE): Buffer {
  const body = randomBytes(size)
  // Clear the four MBR slots first, so random bytes don't read as partitions.
  body.fill(0, 446, 510)
  parts.forEach((p, i) => {
    const at = 446 + i * 16
    body[at] = 0x00
    body[at + 4] = p.type
    body.writeUInt32LE(p.start, at + 8)
    body.writeUInt32LE(p.sectors, at + 12)
  })
  body[510] = 0x55
  body[511] = 0xaa
  return body
}

const sha = (bytes: Buffer, algo: 'sha256' | 'sha1') => createHash(algo).update(bytes).digest('hex')

/** Runs the test copy of 7za with the given arguments, in `cwd`. Resolves when it exits. */
function sevenZip(args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(packer, args, { cwd, windowsHide: true }, (error, _stdout, stderr) => {
      if (error) reject(new Error(`7za ${args.join(' ')} failed: ${stderr || error.message}`))
      else resolve()
    })
  })
}

async function writeZip(file: string, entries: { name: string; data: Buffer; mode?: number }[]): Promise<void> {
  const zip = new ZipFile()
  for (const e of entries) zip.addBuffer(e.data, e.name, e.mode === undefined ? undefined : { mode: e.mode })
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(file))
}

/** The image file name used throughout, plus its bytes, in a new folder. */
async function sourceFolder(image: Buffer): Promise<{ dir: string; img: string }> {
  const dir = await newDir()
  const img = join(dir, 'dArkOS-test.img')
  await writeFile(img, image)
  return { dir, img }
}

/** Lists the folders this check left in a work folder. */
async function jobFolders(work: string): Promise<string[]> {
  return (await readdir(work)).filter((n) => n.startsWith('os-image-'))
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'os-image-test-'))
  // The bundled 7za may not keep its executable bit after install. Tests use an executable copy.
  const dir = join(root, 'tool')
  await mkdir(dir, { recursive: true })
  packer = join(dir, basename(defaultSevenZipPath()))
  await copyFile(defaultSevenZipPath(), packer)
  if (!IS_WINDOWS) await chmod(packer, 0o755)
}, 60000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('checkImage: raw images', () => {
  it('uses a raw .img in place and hashes it in one pass', async () => {
    const { dir, img } = await sourceFolder(buildImage())
    const work = await newDir()
    const body = await readFile(img)
    const result = await checkImage(img, work, { sevenZipPath: join(dir, 'no-such-7za') })
    expect(result).toEqual({
      ok: true,
      path: img,
      size: SIZE,
      sha256: sha(body, 'sha256'),
      sha1: sha(body, 'sha1'),
      partitions: [
        { type: 0x0c, start: 2048 * SECTOR, size: 4096 * SECTOR },
        { type: 0x83, start: 8192 * SECTOR, size: 8192 * SECTOR }
      ]
    })
    expect(await jobFolders(work)).toEqual([])
    expect(await readFile(img)).toEqual(body)
  })

  it('refuses a file that is not an image and has no MBR signature', async () => {
    const data = buildImage()
    data[510] = 0
    const { img } = await sourceFolder(data)
    expect(await checkImage(img, await newDir())).toEqual({ ok: false, reason: 'not-an-image' })
  })

  it('refuses a size that is not a multiple of 512 as damaged', async () => {
    const data = Buffer.concat([buildImage(), Buffer.alloc(100)])
    const { img } = await sourceFolder(data)
    expect(await checkImage(img, await newDir())).toEqual({ ok: false, reason: 'damaged' })
  })

  it('refuses a file that is too small to hold an MBR', async () => {
    const { img } = await sourceFolder(Buffer.alloc(100))
    expect(await checkImage(img, await newDir())).toEqual({ ok: false, reason: 'not-an-image' })
  })

  it('refuses a file with an unsupported extension', async () => {
    const dir = await newDir()
    const file = join(dir, 'notes.txt')
    await writeFile(file, 'hello')
    expect(await checkImage(file, await newDir())).toEqual({ ok: false, reason: 'not-an-image' })
  })

  it('refuses a first part of the wrong number, which must be chosen as .001', async () => {
    const dir = await newDir()
    const file = join(dir, 'x.img.7z.002')
    await writeFile(file, 'x')
    expect(await checkImage(file, await newDir())).toEqual({ ok: false, reason: 'not-an-image' })
  })
})

describe('readMbrPartitions', () => {
  const sector = (entries: { type: number; start: number; sectors: number }[]) => {
    const s = Buffer.alloc(512)
    entries.forEach((e, i) => {
      s[446 + i * 16 + 4] = e.type
      s.writeUInt32LE(e.start, 446 + i * 16 + 8)
      s.writeUInt32LE(e.sectors, 446 + i * 16 + 12)
    })
    s[510] = 0x55
    s[511] = 0xaa
    return s
  }
  const FILE = 64 * 1024 * 1024

  it('accepts a FAT partition first, a Linux one, both inside the file', () => {
    expect(readMbrPartitions(sector(LAYOUT), FILE)).toHaveLength(2)
  })

  it('accepts FAT of types 0x0B, 0x0C, 0x0E and 0x06', () => {
    for (const t of [0x0b, 0x0e, 0x06]) {
      expect(readMbrPartitions(sector([{ type: t, start: 2048, sectors: 100 }, { type: 0x83, start: 4096, sectors: 100 }]), FILE)).not.toBeNull()
    }
  })

  it('refuses with one used partition, or with more than four', () => {
    expect(readMbrPartitions(sector([{ type: 0x0c, start: 2048, sectors: 100 }]), FILE)).toBeNull()
  })

  it('refuses when the first partition is not FAT', () => {
    expect(readMbrPartitions(sector([{ type: 0x83, start: 2048, sectors: 100 }, { type: 0x83, start: 4096, sectors: 100 }]), FILE)).toBeNull()
  })

  it('refuses when there is no Linux partition', () => {
    expect(readMbrPartitions(sector([{ type: 0x0c, start: 2048, sectors: 100 }, { type: 0x07, start: 4096, sectors: 100 }]), FILE)).toBeNull()
  })

  it('refuses a partition that runs past the end of the file', () => {
    expect(readMbrPartitions(sector([{ type: 0x0c, start: 2048, sectors: 100 }, { type: 0x83, start: 200000, sectors: 100 }]), FILE)).toBeNull()
  })

  it('refuses overlapping partitions', () => {
    expect(readMbrPartitions(sector([{ type: 0x0c, start: 2048, sectors: 4000 }, { type: 0x83, start: 4000, sectors: 100 }]), FILE)).toBeNull()
  })

  it('refuses a partition that starts at sector 0', () => {
    expect(readMbrPartitions(sector([{ type: 0x0c, start: 0, sectors: 100 }, { type: 0x83, start: 4096, sectors: 100 }]), FILE)).toBeNull()
  })

  it('reports a damaged image whose partitions are wrong, through checkImage', async () => {
    const data = buildImage([{ type: 0x0c, start: 2048, sectors: 4096 }])
    const { img } = await sourceFolder(data)
    expect(await checkImage(img, await newDir())).toEqual({ ok: false, reason: 'damaged' })
  })
})

describe('checkImage: archives', () => {
  let base: Buffer

  beforeAll(() => {
    base = buildImage()
  })

  it('unpacks .img.xz, .img.gz, .zip and .7z, and returns the unpacked .img', async () => {
    for (const kind of ['xz', 'gz', 'zip', '7z'] as const) {
      const { dir, img } = await sourceFolder(base)
      const work = await newDir()
      let archive: string
      if (kind === 'zip') {
        archive = join(dir, 'release.zip')
        await writeZip(archive, [
          { name: 'README.txt', data: Buffer.from('notes') },
          { name: 'dArkOS-test.img', data: base }
        ])
      } else if (kind === 'xz') {
        archive = join(dir, 'release.img.xz')
        await sevenZip(['a', '-txz', '-y', '-bd', archive, basename(img)], dir)
      } else if (kind === 'gz') {
        archive = join(dir, 'release.img.gz')
        await sevenZip(['a', '-tgzip', '-y', '-bd', archive, basename(img)], dir)
      } else {
        archive = join(dir, 'release.7z')
        await sevenZip(['a', '-t7z', '-mx=1', '-y', '-bd', archive, basename(img)], dir)
      }
      const result = await checkImage(archive, work, {  })
      expect(result.ok, kind).toBe(true)
      if (!result.ok) continue
      expect(result.path.startsWith(work), kind).toBe(true)
      expect(result.path.endsWith('.img'), kind).toBe(true)
      expect(result.sha256, kind).toBe(sha(base, 'sha256'))
      expect(result.sha1, kind).toBe(sha(base, 'sha1'))
      expect(result.size, kind).toBe(SIZE)
    }
  }, 120000)

  it('unpacks a multi-part .7z.001 when every part is there', async () => {
    const { dir, img } = await sourceFolder(base)
    const work = await newDir()
    await sevenZip(['a', '-t7z', '-mx=1', '-v1m', '-y', '-bd', join(dir, 'split.7z'), basename(img)], dir)
    expect((await readdir(dir)).filter((n) => /^split\.7z\.\d{3}$/.test(n)).length).toBeGreaterThan(2)
    const result = await checkImage(join(dir, 'split.7z.001'), work, {  })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.sha256).toBe(sha(base, 'sha256'))
  }, 120000)

  it('refuses a multi-part set with a missing middle part', async () => {
    const { dir, img } = await sourceFolder(base)
    await sevenZip(['a', '-t7z', '-mx=1', '-v1m', '-y', '-bd', join(dir, 'gap.7z'), basename(img)], dir)
    await rm(join(dir, 'gap.7z.002'))
    expect(await checkImage(join(dir, 'gap.7z.001'), await newDir(), {  })).toEqual({ ok: false, reason: 'missing-part' })
  }, 120000)

  it('refuses a multi-part set with its last part missing', async () => {
    const { dir, img } = await sourceFolder(base)
    await sevenZip(['a', '-t7z', '-mx=1', '-v1m', '-y', '-bd', join(dir, 'tail.7z'), basename(img)], dir)
    const parts = (await readdir(dir)).filter((n) => /^tail\.7z\.\d{3}$/.test(n)).sort()
    await rm(join(dir, parts[parts.length - 1]!))
    const result = await checkImage(join(dir, 'tail.7z.001'), await newDir(), {  })
    expect(result).toEqual({ ok: false, reason: 'missing-part' })
  }, 120000)

  it('unpacks an archive inside an archive: .img.xz.7z.001', async () => {
    const { dir, img } = await sourceFolder(base)
    await sevenZip(['a', '-txz', '-y', '-bd', join(dir, 'inner.img.xz'), basename(img)], dir)
    await sevenZip(['a', '-t7z', '-mx=1', '-v2m', '-y', '-bd', join(dir, 'image.img.xz.7z'), 'inner.img.xz'], dir)
    const work = await newDir()
    const result = await checkImage(join(dir, 'image.img.xz.7z.001'), work, {  })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.sha256).toBe(sha(base, 'sha256'))
  }, 120000)

  it('refuses a corrupt .img.xz as damaged, and leaves nothing behind', async () => {
    const { dir, img } = await sourceFolder(base)
    await sevenZip(['a', '-txz', '-y', '-bd', join(dir, 'bad.img.xz'), basename(img)], dir)
    const archive = join(dir, 'bad.img.xz')
    const bytes = await readFile(archive)
    const mid = Math.floor(bytes.length / 2)
    for (let i = 0; i < 64; i++) bytes[mid + i] = bytes[mid + i]! ^ 0xff
    await writeFile(archive, bytes)
    const work = await newDir()
    expect(await checkImage(archive, work, {  })).toEqual({ ok: false, reason: 'damaged' })
    expect(await jobFolders(work)).toEqual([])
  }, 120000)

  it('refuses an archive with a link in it', async () => {
    const dir = await newDir()
    const archive = join(dir, 'links.zip')
    await writeZip(archive, [
      { name: 'dArkOS-test.img', data: base },
      { name: 'shortcut', data: Buffer.from('dArkOS-test.img'), mode: 0o120777 }
    ])
    expect(await checkImage(archive, await newDir(), {  })).toEqual({ ok: false, reason: 'other' })
  }, 60000)

  it('refuses an archive with an entry that climbs out of the work folder', async () => {
    const dir = await newDir()
    const archive = join(dir, 'escape.zip')
    // yazl won't write a name with "..", so write "XXXXX.img" and patch the name in both zip headers.
    await writeZip(archive, [{ name: 'XXXXX.img', data: base }])
    const patched = Buffer.from((await readFile(archive)).toString('latin1').split('XXXXX.img').join('../XX.img'), 'latin1')
    await writeFile(archive, patched)
    const work = await newDir()
    expect(await checkImage(archive, work, {  })).toEqual({ ok: false, reason: 'other' })
    // Nothing was written next to the work folder either.
    await expect(stat(join(dirname(work), 'XX.img'))).rejects.toThrow()
  }, 60000)

  it('refuses an archive with two .img files', async () => {
    const dir = await newDir()
    const archive = join(dir, 'two.zip')
    await writeZip(archive, [
      { name: 'a.img', data: base },
      { name: 'b.img', data: base }
    ])
    expect(await checkImage(archive, await newDir(), {  })).toEqual({ ok: false, reason: 'other' })
  }, 60000)

  it('refuses an archive with no .img in it', async () => {
    const dir = await newDir()
    const archive = join(dir, 'docs.zip')
    await writeZip(archive, [{ name: 'README.txt', data: Buffer.from('nothing here') }])
    expect(await checkImage(archive, await newDir(), {  })).toEqual({ ok: false, reason: 'not-an-image' })
  }, 60000)

  it('refuses an archive whose unpacked size is over the limit', async () => {
    const dir = await newDir()
    const archive = join(dir, 'big.zip')
    await writeZip(archive, [{ name: 'a.img', data: base }])
    const result = await checkImage(archive, await newDir(), { maxUnpackedBytes: 1024 })
    expect(result).toEqual({ ok: false, reason: 'other' })
  }, 60000)

  it('refuses before unpacking when the work folder has too little free space', async () => {
    const dir = await newDir()
    const archive = join(dir, 'space.zip')
    await writeZip(archive, [{ name: 'a.img', data: base }])
    const work = await newDir()
    const result = await checkImage(archive, work, { freeBytes: 1024 })
    expect(result).toEqual({ ok: false, reason: 'too-little-space' })
    expect(await readdir(work)).toEqual([])
  }, 60000)

  it('treats the raw image as fine with too little space, since nothing is unpacked', async () => {
    const { img } = await sourceFolder(base)
    const result = await checkImage(img, await newDir(), { freeBytes: 0 })
    expect(result.ok).toBe(true)
  })

  it('stops when cancelled while hashing, and removes only the folder it made', async () => {
    const { dir, img } = await sourceFolder(base)
    await sevenZip(['a', '-txz', '-y', '-bd', join(dir, 'c.img.xz'), basename(img)], dir)
    const work = await newDir()
    await writeFile(join(work, 'keep.txt'), 'mine')
    const controller = new AbortController()
    const result = await checkImage(join(dir, 'c.img.xz'), work, {
      signal: controller.signal,
      onProgress: (p) => {
        if (p.stage === 'hashing') controller.abort()
      }
    })
    expect(result).toEqual({ ok: false, reason: 'cancelled' })
    expect(await jobFolders(work)).toEqual([])
    expect(await readFile(join(work, 'keep.txt'), 'utf8')).toBe('mine')
  }, 120000)

  it('does nothing when cancelled before it starts', async () => {
    const { img } = await sourceFolder(base)
    const work = await newDir()
    const controller = new AbortController()
    controller.abort()
    expect(await checkImage(img, work, { signal: controller.signal })).toEqual({ ok: false, reason: 'cancelled' })
    expect(await readdir(work)).toEqual([])
  })
})

describe('checkImage: the 7-Zip helper', () => {
  it('throws a clear ToolUnavailableError when the helper is missing, for archives only', async () => {
    const dir = await newDir()
    const archive = join(dir, 'x.img.xz')
    await writeFile(archive, 'not really xz')
    const missing = join(dir, 'missing', '7za')
    await expect(checkImage(archive, await newDir(), { sevenZipPath: missing })).rejects.toBeInstanceOf(ToolUnavailableError)
    await expect(checkImage(archive, await newDir(), { sevenZipPath: missing })).rejects.toThrow(/is missing/)
  })

  it('runs a helper that is not marked runnable from a private copy, and removes the copy', async () => {
    const dir = await newDir()
    const img = join(dir, 'dArkOS-test.img')
    const image = buildImage()
    await writeFile(img, image)
    const archive = join(dir, 'release.img.xz')
    await sevenZip(['a', '-txz', '-y', '-bd', archive, basename(img)], dir)
    const plainDir = join(dir, 'plain-helper')
    await mkdir(plainDir, { recursive: true })
    const plain = join(plainDir, basename(defaultSevenZipPath()))
    await copyFile(defaultSevenZipPath(), plain)
    await chmod(plain, 0o644)
    const work = await newDir()
    const result = await checkImage(archive, work, { sevenZipPath: plain })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.sha256).toBe(sha(image, 'sha256'))
    expect((await readdir(work)).filter((n) => n.startsWith('os-tool-'))).toEqual([])
    expect(await readdir(plainDir)).toEqual([basename(defaultSevenZipPath())])
  }, 120000)

  it('maps the packaged path from app.asar to app.asar.unpacked', () => {
    expect(unpackedPath('/Apps/RK3326/resources/app.asar/node_modules/7zip-bin/linux/x64/7za')).toBe(
      '/Apps/RK3326/resources/app.asar.unpacked/node_modules/7zip-bin/linux/x64/7za'
    )
    expect(unpackedPath('C:\\Apps\\app.asar\\node_modules\\7zip-bin\\win\\x64\\7za.exe')).toBe(
      'C:\\Apps\\app.asar.unpacked\\node_modules\\7zip-bin\\win\\x64\\7za.exe'
    )
    expect(unpackedPath('/dev/app/7za')).toBe('/dev/app/7za')
  })
})

describe('parseListing and entry names', () => {
  it('reads entries after the last ten-dash line and spots links and folders', () => {
    const text = [
      '',
      'Listing archive: x.zip',
      '',
      '----------',
      'Path = a.img',
      'Size = 100',
      'Attributes = A_ -rw-r--r--',
      '',
      'Path = link',
      'Size = 7',
      'Attributes = A_ lrwxrwxrwx',
      '',
      'Path = sub',
      'Folder = +',
      'Attributes = D_ drwxr-xr-x',
      ''
    ].join('\n')
    const entries = parseListing(text)
    expect(entries).toEqual([
      { path: 'a.img', size: 100, isDir: false, isLink: false },
      { path: 'link', size: 7, isDir: false, isLink: true },
      { path: 'sub', size: null, isDir: true, isLink: false }
    ])
  })

  it('reads a single-stream archive, which has no path, as one entry', () => {
    const text = ['Path = x.img.xz', 'Type = xz', '', '----------', 'Size = 3000000', 'Packed Size = 3000220', ''].join('\n')
    expect(parseListing(text)).toEqual([{ path: null, size: 3000000, isDir: false, isLink: false }])
  })

  it('refuses names that are absolute, climb with "..", or name a drive', () => {
    expect(isSafeEntryName('a/b.img')).toBe(true)
    expect(isSafeEntryName('../x.img')).toBe(false)
    expect(isSafeEntryName('a/../../x.img')).toBe(false)
    expect(isSafeEntryName('..\\x.img')).toBe(false)
    expect(isSafeEntryName('/x.img')).toBe(false)
    expect(isSafeEntryName('C:\\x.img')).toBe(false)
    expect(isSafeEntryName('')).toBe(false)
  })
})

describe('compareHash', () => {
  const data = Buffer.from('an image for comparing hashes')
  const check: ImageCheck = { ok: true, path: '/work/dArkOS-test.img', size: data.length, sha256: sha(data, 'sha256'), sha1: sha(data, 'sha1'), partitions: [] }
  const sha1Only: SystemInfo = { ...SYSTEMS[0]!, publishedHash: { kind: 'sha1', of: 'image' } }
  const none: SystemInfo = { ...SYSTEMS[0]!, publishedHash: null }
  const download: SystemInfo = { ...SYSTEMS[0]!, publishedHash: { kind: 'sha256', of: 'download' } }

  it('matches pasted SHA-256 and SHA-1 in the forms people paste, and says which it compared', () => {
    const s256 = sha(data, 'sha256')
    const s1 = sha(data, 'sha1')
    const colons = s256.match(/.{2}/g)!.join(':')
    const spaced = s256.match(/.{4}/g)!.join(' ')
    const pasted = [
      s256,
      s256.toUpperCase(),
      colons,
      spaced,
      `SHA256: ${s256}`,
      `sha-256 = ${s256}`,
      `${s256}  dArkOS-test.img`,
      `  ${s256}\n`
    ]
    for (const p of pasted) {
      const r = compareHash(check, none, p)
      expect(r.status, p).toBe('matches')
      expect(r.algorithm).toBe('SHA-256')
      expect(r.note).toMatch(/Compared the SHA-256 of dArkOS-test\.img/)
    }
    expect(compareHash(check, sha1Only, s1)).toMatchObject({ status: 'matches', algorithm: 'SHA-1' })
    expect(compareHash(check, sha1Only, s1.toUpperCase())).toMatchObject({ status: 'matches', algorithm: 'SHA-1' })
  })

  it('reports a different hash as does-not-match, with the algorithm it used', () => {
    expect(compareHash(check, sha1Only, '0'.repeat(40))).toMatchObject({ status: 'does-not-match', algorithm: 'SHA-1' })
    expect(compareHash(check, none, '1'.repeat(64))).toMatchObject({ status: 'does-not-match', algorithm: 'SHA-256' })
  })

  it('has nothing to compare for empty, unreadable or wrongly sized text', () => {
    for (const text of ['', 'please see the release page', 'ab12']) {
      expect(compareHash(check, sha1Only, text)).toMatchObject({ status: 'nothing-to-compare', algorithm: null })
    }
  })

  it('has nothing to compare when the image was not checked', () => {
    expect(compareHash({ ok: false, reason: 'damaged' }, sha1Only, sha(data, 'sha1'))).toMatchObject({ status: 'nothing-to-compare', algorithm: null })
  })

  it('does not compare an image with a project hash of the download, and says to hash the download', () => {
    const r = compareHash(check, download, sha(data, 'sha256'))
    expect(r.status).toBe('nothing-to-compare')
    expect(r.note).toMatch(/Hash the downloaded file/)
  })

  it('compares a downloaded file hashed with hashFile, against the project hash of the download', async () => {
    const dir = await newDir()
    const download_ = join(dir, 'release.7z')
    await writeFile(download_, data)
    const hashes = await hashFile(download_)
    expect(hashes).not.toBe('cancelled')
    if (hashes === 'cancelled') return
    const r = compareHash(hashes, download, sha(data, 'sha256'))
    expect(r).toMatchObject({ status: 'matches', algorithm: 'SHA-256' })
    expect(r.note).toMatch(/release\.7z/)
    expect(compareHash(hashes, download, sha(data, 'sha1'))).toMatchObject({ status: 'matches', algorithm: 'SHA-1' })
  })

  it('normalises typed text', () => {
    expect(normaliseTypedHash('  AB:cd ')).toBeNull()
    const hex = '0a'.repeat(20)
    expect(normaliseTypedHash(hex.toUpperCase())).toBe(hex)
    expect(normaliseTypedHash(`${hex}  file.img`)).toBe(hex)
  })
})

describe('hashFile', () => {
  it('gives SHA-1 and SHA-256 of a file, and reports progress', async () => {
    const dir = await newDir()
    const file = join(dir, 'x.bin')
    const body = randomBytes(3 * 1024 * 1024 + 17)
    await writeFile(file, body)
    const seen: number[] = []
    const h = await hashFile(file, undefined, (done) => seen.push(done))
    expect(h).toEqual({ path: file, size: body.length, sha256: sha(body, 'sha256'), sha1: sha(body, 'sha1') })
    expect(seen[seen.length - 1]).toBe(body.length)
  })

  it('returns cancelled when the signal is already aborted', async () => {
    const dir = await newDir()
    const file = join(dir, 'x.bin')
    await writeFile(file, 'abc')
    const c = new AbortController()
    c.abort()
    expect(await hashFile(file, c.signal)).toBe('cancelled')
  })
})

describe('shipped data works with checkImage', () => {
  it('the dArkOSRE entry publishes a SHA-1 of the image', () => {
    const s = SYSTEMS.find((x: SystemEntry) => x.id === 'darkosre')
    expect(s?.publishedHash).toEqual({ kind: 'sha1', of: 'image' })
  })
})
