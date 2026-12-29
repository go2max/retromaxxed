import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkPort, scanPortFolders, scriptProblem, type PortFile, NOT_COMPLETE_ADVICE } from '../src/core/ports-complete'

// Made-up ports only. Nothing is downloaded, and no real port is read.

let root: string | null = null
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
  root = null
})

const text = (name: string, body: string): PortFile => ({ name, size: Buffer.byteLength(body), head: Buffer.from(body), tail: Buffer.from(body.slice(-64)) })
const bytes = (name: string, data: Buffer): PortFile => ({ name, size: data.length, head: data.subarray(0, 4096), tail: data.subarray(Math.max(0, data.length - 64)) })
const goodScript = text('Made Game.sh', '#!/bin/bash\ncd "$GAMEDIR"\n./made-game --run\n')
const goodFolder = { name: 'Made Game', files: [text('made-game', 'binary-ish but text here\n'), text('config.txt', 'speed=2\n')] }
const present = new Set(['Made Game'])

describe('a whole port', () => {
  it('has no problem', () => {
    expect(checkPort(goodScript, goodFolder, present)).toEqual([])
  })
})

describe('a start script that is not text', () => {
  it('zeros are damaged, for certain', () => {
    const script = bytes('Zero.sh', Buffer.alloc(300))
    const problems = checkPort(script, null, new Set())
    expect(problems[0]!.code).toBe('damaged-script')
    expect(problems[0]!.text).toMatch(/zeros/)
    expect(problems[0]!.text).toContain(NOT_COMPLETE_ADVICE)
  })

  it('random bytes are damaged, for certain', () => {
    let seed = 7
    const data = Buffer.alloc(300)
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      data[i] = seed & 0xff
    }
    expect(checkPort(bytes('Random.sh', data), null, new Set())[0]!.code).toBe('damaged-script')
  })

  it('an empty script is damaged', () => {
    expect(checkPort(bytes('Empty.sh', Buffer.alloc(0)), null, new Set())[0]!.text).toMatch(/empty/)
  })

  it('text that does not start with #! is not a start script', () => {
    expect(scriptProblem(Buffer.from('echo hi\n'), 8)).toMatch(/#!/)
  })
})

describe('a folder that is missing or empty', () => {
  it('a script that names a folder which is not there says so', () => {
    const script = text('Lost.sh', '#!/bin/bash\ncd ports/Lost Folder/\n./run\n')
    const problems = checkPort(script, null, new Set())
    expect(problems.map((p) => p.code)).toEqual(['missing-folder'])
    expect(problems[0]!.text).toMatch(/Lost Folder/)
  })

  it('a folder with no files is empty', () => {
    const problems = checkPort(goodScript, { name: 'Made Game', files: [] }, present)
    expect(problems.map((p) => p.code)).toEqual(['empty-folder'])
  })

  it('a folder whose files are all zeros is damaged', () => {
    const folder = { name: 'Made Game', files: [bytes('made-game', Buffer.alloc(900)), bytes('config.txt', Buffer.alloc(40))] }
    expect(checkPort(goodScript, folder, present).map((p) => p.code)).toEqual(['folder-damaged'])
  })

  it('a folder with one good file is not damaged', () => {
    const folder = { name: 'Made Game', files: [bytes('made-game', Buffer.alloc(900)), text('config.txt', 'speed=2\n')] }
    expect(checkPort(goodScript, folder, present)).toEqual([])
  })
})

describe('the size hint is only a hint', () => {
  it('a file of a whole number of 8 KB that ends mid-line is a hint, not a problem of certainty', () => {
    const body = 'x'.repeat(8192)
    const folder = { name: 'Made Game', files: [{ name: 'made-game', size: 8192, head: Buffer.from(body.slice(0, 4096)), tail: Buffer.from('xxxx') }, text('config.txt', 'speed=2\n')] }
    const problems = checkPort(goodScript, folder, present)
    expect(problems.map((p) => [p.code, p.hint])).toEqual([['maybe-cut', true]])
  })
})

describe('reading a ports folder on a card', () => {
  it('finds a damaged script and a missing folder in a made-up ports folder, and changes nothing', async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-ports-'))
    const ports = join(root, 'ports')
    await mkdir(join(ports, 'Made Game'), { recursive: true })
    await writeFile(join(ports, 'Made Game.sh'), '#!/bin/bash\n./made-game\n')
    await writeFile(join(ports, 'Made Game', 'made-game'), 'text\n')
    await writeFile(join(ports, 'Zeroed.sh'), Buffer.alloc(200))
    await writeFile(join(ports, 'Lost.sh'), '#!/bin/bash\ncd ports/Gone Folder/\n')
    const results = await scanPortFolders([{ mountPath: root, label: 'TOOLS' }])
    const files = results.map((r) => r.file).sort()
    expect(files).toEqual(['TOOLS: Lost.sh', 'TOOLS: Zeroed.sh'])
    expect(results.flatMap((r) => r.problems.map((p) => p.code)).sort()).toEqual(['damaged-script', 'missing-folder'])
  })
})
