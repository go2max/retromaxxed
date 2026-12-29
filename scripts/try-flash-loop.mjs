#!/usr/bin/env node
/**
 * Writes a small partitioned image to a loop device this script creates, through the real write path
 * (src/core/flash/write.ts), then checks the partition table and the bytes. Linux, as root, only.
 * It opens and changes only the loop device it made, and deletes only the files it made.
 * Needs Node 22.18 or newer (TypeScript is read directly). Run:  sudo node scripts/try-flash-loop.mjs
 */
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { constants, realpathSync } from 'node:fs'
import { mkdir, open, rm, rmdir, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const WRITE_TS = resolve(here, '../src/core/flash/write.ts')
const WORK = join(realpathSync.native(tmpdir()), 'rk3326-flash-loop')
const LOOP_BYTES = 64 * 1024 * 1024
const SECTOR = 512
// Two partitions: 8 MB FAT-type at sector 2048, 8 MB Linux-type at sector 20480.
const PARTS = [
  { type: 0x0c, start: 2048, sectors: 16384 },
  { type: 0x83, start: 20480, sectors: 16384 }
]
const IMAGE_BYTES = (PARTS[1].start + PARTS[1].sectors) * SECTOR

function say(line) {
  process.stdout.write(`${line}\n`)
}

function buildImage() {
  const data = randomBytes(IMAGE_BYTES)
  data.fill(0, 446, 512)
  PARTS.forEach((p, i) => {
    const e = 446 + i * 16
    data[e] = 0x00
    data.writeUInt8(p.type, e + 4)
    data.writeUInt32LE(p.start, e + 8)
    data.writeUInt32LE(p.sectors, e + 12)
  })
  data[510] = 0x55
  data[511] = 0xaa
  return data
}

function parseMbr(first) {
  if (first[510] !== 0x55 || first[511] !== 0xaa) return null
  const parts = []
  for (let i = 0; i < 4; i++) {
    const e = 446 + i * 16
    const type = first[e + 4]
    if (type === 0) continue
    parts.push({ type, start: first.readUInt32LE(e + 8), sectors: first.readUInt32LE(e + 12) })
  }
  return parts
}

async function readBytes(device, length) {
  const fh = await open(device, 'r')
  try {
    const buf = Buffer.alloc(length)
    let got = 0
    while (got < length) {
      const r = await fh.read(buf, got, length - got, got)
      if (r.bytesRead === 0) break
      got += r.bytesRead
    }
    return buf.subarray(0, got)
  } finally {
    await fh.close()
  }
}

async function main() {
  if (process.platform !== 'linux' || (typeof process.getuid === 'function' && process.getuid() !== 0)) {
    say('skipped: this check needs Linux and root')
    return 0
  }
  await mkdir(WORK, { recursive: true })
  const tag = `${process.pid}-${Date.now()}`
  const imagePath = join(WORK, `loop-image-${tag}.img`)
  const backingPath = join(WORK, `loop-backing-${tag}.img`)
  let device = null
  let ok = false

  try {
    const image = buildImage()
    await writeFile(imagePath, image)
    const sha256 = createHash('sha256').update(image).digest('hex')
    await writeFile(backingPath, Buffer.alloc(0))
    await truncate(backingPath, LOOP_BYTES)

    // Only a loop device we create ourselves. Its back file must be ours.
    const made = await run('losetup', ['--find', '--show', backingPath])
    device = made.stdout.trim()
    if (!/^\/dev\/loop\d+$/.test(device)) throw new Error(`unexpected device name: ${device}`)
    const listed = await run('losetup', ['--list', '--noheadings', '--output', 'NAME,BACK-FILE'])
    const row = listed.stdout.split('\n').find((l) => l.trim().startsWith(device))
    if (!row || !row.includes(backingPath)) throw new Error(`${device} is not backed by our file`)
    say(`loop device ${device} made from a temporary file`)

    const { writeImage } = await import(pathToFileURL(WRITE_TS).href)
    const size = Number((await run('blockdev', ['--getsize64', device])).stdout.trim())
    const stages = new Set()
    const result = await writeImage(device, imagePath, {
      cardBytes: size,
      image: { size: IMAGE_BYTES, sha256 },
      openDevice: async (path, purpose) =>
        open(path, purpose === 'write' ? constants.O_RDWR | constants.O_EXCL : 'r'),
      onProgress: (p) => stages.add(p.stage)
    })
    say(`write outcome: ${JSON.stringify(result.outcome)}`)
    if (result.outcome.status !== 'done') throw new Error('write did not finish')
    say(`stages seen: ${[...stages].join(', ')}`)

    // Partition table, by sfdisk when it is installed, and always by reading the first sector ourselves.
    let sfdisk = 'not installed, so not run'
    try {
      const dump = await run('sfdisk', ['-d', device])
      sfdisk = dump.stdout.includes('start=') ? 'ok' : 'no partitions listed'
      if (!dump.stdout.includes(`start=${PARTS[0].start}`) || !dump.stdout.includes(`start=${PARTS[1].start}`)) {
        throw new Error('sfdisk does not list the expected partitions')
      }
    } catch (error) {
      if (error.code === 'ENOENT') sfdisk = 'not installed, so not run'
      else throw error
    }
    say(`sfdisk check: ${sfdisk}`)

    const first = await readBytes(device, SECTOR)
    const parts = parseMbr(first)
    const expected = PARTS.map((p) => ({ type: p.type, start: p.start, sectors: p.sectors }))
    if (JSON.stringify(parts) !== JSON.stringify(expected)) {
      throw new Error(`partition table differs: ${JSON.stringify(parts)}`)
    }
    say(`partition table as expected: ${parts.map((p) => `type 0x${p.type.toString(16)} at ${p.start}`).join(', ')}`)

    const back = await readBytes(device, IMAGE_BYTES)
    const hash = createHash('sha256').update(back).digest('hex')
    if (hash !== sha256) throw new Error('hash of the card does not match the image')
    say(`sha256 of the card matches the image (${sha256.slice(0, 16)}...)`)
    ok = true
  } catch (error) {
    say(`FAILED: ${error.message}`)
  } finally {
    if (device) {
      await run('losetup', ['-d', device]).then(
        () => say(`detached ${device}`),
        (e) => say(`could not detach ${device}: ${e.message}`)
      )
    }
    await rm(imagePath, { force: true })
    await rm(backingPath, { force: true })
    // Removes the work folder only if it is empty now.
    await rmdir(WORK).catch(() => undefined)
  }
  return ok ? 0 : 1
}

main().then(
  (code) => process.exit(code),
  (error) => {
    say(`FAILED: ${error.message}`)
    process.exit(1)
  }
)
