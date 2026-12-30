import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFacts } from '../src/core/handheld-facts'
import { factsView, FACTS_FILE, MAX_FACTS_BYTES } from '../src/core/handheld-facts-view'
import { factsWords } from '../src/renderer/src/handheld/ProjectFacts'
import type { Drive } from '../src/core/types'

const HEAD = 'RK3326 Studio facts for the project\nApp version: 0.3.0\n'
const GOOD = `${HEAD}Kernel version: 4.4.189\nLines left out to keep private things out: 2\n`

describe('the facts file text', () => {
  it('says not made when there is no text, and unreadable for anything that is not our file', () => {
    expect(factsView(null)).toEqual({ kind: 'not-made' })
    expect(factsView('')).toEqual({ kind: 'unreadable' })
    expect(factsView('Kernel version: 4.4.189\nLines left out to keep private things out: 0\n')).toEqual({ kind: 'unreadable' })
    expect(factsView(GOOD.replace('\n', '\r\n'))).toEqual({ kind: 'unreadable' })
    expect(factsView(GOOD + '\u0000')).toEqual({ kind: 'unreadable' })
    expect(factsView(GOOD + '\u001b[31m red\n')).toEqual({ kind: 'unreadable' })
    expect(factsView(GOOD + 'x'.repeat(201) + '\n')).toEqual({ kind: 'unreadable' })
    // No count line: the file was not finished by the handheld, so it is not trusted.
    expect(factsView(HEAD + 'Kernel version: 4.4.189\n')).toEqual({ kind: 'unreadable' })
  })

  it('reads a good file: its lines, how many were left out, and the whole text', () => {
    const view = factsView(GOOD)
    expect(view).toEqual({ kind: 'ready', text: GOOD, lines: 4, leftOut: 2 })
  })

  it('says the same words for each answer, and the count of left out lines', () => {
    expect(factsWords(null).lead).toBe('Checking the card…')
    expect(factsWords({ kind: 'not-made' }).lead).toBe('Not made yet.')
    expect(factsWords({ kind: 'unreadable' }).lead).toBe("Couldn't read the facts file.")
    expect(factsWords({ kind: 'ready', text: GOOD, lines: 4, leftOut: 0 }).detail).toContain('Nothing was left out.')
    expect(factsWords({ kind: 'ready', text: GOOD, lines: 4, leftOut: 1 }).detail).toContain('1 line left out')
    expect(factsWords({ kind: 'ready', text: GOOD, lines: 4, leftOut: 2 }).detail).toContain('2 lines left out')
    expect(factsWords({ kind: 'ready', text: GOOD, lines: 4, leftOut: 2 }).detail).toContain('Nothing is sent')
  })
})

describe('the desktop reads the file beside the card', () => {
  let root: string
  const drive = (): Drive => ({
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: join(root, 'roms') }]
  })
  const file = () => join(root, 'roms', 'rk3326-studio', FACTS_FILE)
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rk3326-facts-read-'))
    mkdirSync(join(root, 'roms', 'rk3326-studio'), { recursive: true })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('says not made when the handheld has not written the file', async () => {
    expect(await readFacts(drive())).toEqual({ kind: 'not-made' })
  })

  it('reads the file the handheld wrote', async () => {
    writeFileSync(file(), GOOD)
    expect(await readFacts(drive())).toEqual({ kind: 'ready', text: GOOD, lines: 4, leftOut: 2 })
  })

  it('says unreadable for a file that is too big, damaged or not ours', async () => {
    writeFileSync(file(), GOOD + 'a'.repeat(MAX_FACTS_BYTES))
    expect(await readFacts(drive())).toEqual({ kind: 'unreadable' })
    writeFileSync(file(), 'not the file the handheld writes\n')
    expect(await readFacts(drive())).toEqual({ kind: 'unreadable' })
  })

  it('says unreadable, and does not follow, a link', async () => {
    if (process.platform === 'win32') return
    writeFileSync(join(root, 'secret.txt'), GOOD)
    symlinkSync(join(root, 'secret.txt'), file())
    expect(await readFacts(drive())).toEqual({ kind: 'unreadable' })
  })

  it('says not made when there is no card', async () => {
    const none: Drive = { ...drive(), partitions: [] }
    expect(await readFacts(none)).toEqual({ kind: 'not-made' })
  })
})
