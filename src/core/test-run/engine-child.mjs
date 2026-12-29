// Game Test Run engine. Runs in its OWN process (see engine.ts). Plain JavaScript so Node can start it
// without a build step. Started with `node --permission --allow-fs-read=<this file>[,<core file>]`,
// so it cannot read other files, start other programs or use workers.
//
// Input (stdin): 4 bytes big-endian header length, then a JSON header, then the game bytes.
//   header = { frames, presses: [{frame, button, down}], checkpointEvery, samplesPerMessage, gameBytes }
// Output (stdout): one JSON object per line:
//   {"t":"samples","items":[[frame,pictureHash,soundHash,stateHash,pressed(0|1)], ...]}
//   {"t":"error","reason":"..."}
//   {"t":"done","frames":N}
// The parent checks every line. This file is not trusted to be right, only to be separate.
import { createHash } from 'node:crypto'
import { writeSync } from 'node:fs'
import { argv, stdin, exit } from 'node:process'
import { pathToFileURL } from 'node:url'

const MAX_HEADER = 1024 * 1024
const MAX_GAME = 64 * 1024 * 1024

// Written straight to the pipe, and only then does this process go on. process.stdout is not used: on macOS and Windows
// it writes later, so exit() would cut off the last lines and a good run would look like a failed one.
function send(obj) {
  const bytes = Buffer.from(JSON.stringify(obj) + '\n', 'utf8')
  let at = 0
  while (at < bytes.length) {
    try {
      at += writeSync(1, bytes, at)
    } catch (error) {
      if (error?.code !== 'EAGAIN') exit(3)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2) // the pipe is full: give the reader 2 ms
    }
  }
}

function fail(reason) {
  send({ t: 'error', reason })
  exit(2)
}

function readAll(stream, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    stream.on('data', (c) => {
      total += c.length
      if (total > limit) {
        reject(new Error('input too large'))
        stream.destroy()
        return
      }
      chunks.push(c)
    })
    stream.on('end', () => resolve(Buffer.concat(chunks)))
    stream.on('error', reject)
  })
}

function hash16(bytes) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16)
}

function bytesOf(v) {
  if (v instanceof Uint8Array) return v
  return null
}

async function main() {
  const input = await readAll(stdin, MAX_HEADER + MAX_GAME + 8)
  if (input.length < 4) fail('no input')
  const headerLength = input.readUInt32BE(0)
  if (headerLength > MAX_HEADER || input.length < 4 + headerLength) fail('bad header')
  let header
  try {
    header = JSON.parse(input.subarray(4, 4 + headerLength).toString('utf8'))
  } catch {
    fail('bad header JSON')
  }
  const game = input.subarray(4 + headerLength)
  if (game.length === 0 || game.length > MAX_GAME) fail('bad game size')

  const coreFile = argv[2]
  if (!coreFile) fail('no emulator core is installed')
  let createCore
  try {
    // A bare Windows path (C:\...) is not a valid import specifier; a file URL works everywhere.
    ;({ createCore } = await import(pathToFileURL(coreFile).href))
  } catch {
    fail('could not start the emulator core')
  }
  if (typeof createCore !== 'function') fail('core has no createCore')

  const core = createCore(new Uint8Array(game))
  const presses = header.presses
  let pi = 0
  let batch = []
  const perMessage = header.samplesPerMessage

  for (let frame = 0; frame < header.frames; frame++) {
    const now = []
    while (pi < presses.length && presses[pi].frame === frame) {
      now.push(presses[pi])
      pi++
    }
    let out
    try {
      out = core.step(now)
    } catch {
      fail('the emulator core stopped with an error')
    }
    const picture = bytesOf(out?.picture)
    const sound = bytesOf(out?.sound)
    const state = bytesOf(out?.state)
    if (!picture || !sound || !state) fail('the emulator core returned something unexpected')
    batch.push([frame, hash16(picture), hash16(sound), hash16(state), now.length > 0 ? 1 : 0])
    if (batch.length >= perMessage) {
      send({ t: 'samples', items: batch })
      batch = []
    }
  }
  if (batch.length > 0) send({ t: 'samples', items: batch })
  send({ t: 'done', frames: header.frames })
  exit(0)
}

main().catch(() => fail('engine failed'))
