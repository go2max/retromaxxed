import { mkdir, readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { checkFolder } from '../src/core/ps1-discs-cli'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { makeDisc } from './ps1-fixtures'
import { readdirSync } from 'node:fs'

// The command-line helper reads one psx folder and prints a table. It changes nothing, and it reads a made-up folder.

let f: CardFixture | null = null
afterEach(async () => {
  if (f) await cleanup(f.root)
  f = null
})

describe('the command-line helper', () => {
  it('prints one row per game with the plain outcome, and changes no file', async () => {
    f = await makeCard('cli card')
    const psx = `${f.games}/psx`
    await mkdir(psx, { recursive: true })
    await put(f.games, 'psx/Good.bin', makeDisc())
    await put(f.games, 'psx/Good.cue', 'FILE "Good.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
    await put(f.games, 'psx/Cut.bin', makeDisc({ cut: true }))
    await put(f.games, 'psx/Cut.cue', 'FILE "Cut.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
    const before = readdirSync(psx).sort()
    const beforeGood = await readFile(`${psx}/Good.bin`)
    const lines = await checkFolder(psx)
    const text = lines.join('\n')
    expect(text).toMatch(/Good\.cue\s+fine/)
    expect(text).toMatch(/Cut\.cue\s+MENU \(most likely\)/)
    expect(text).toMatch(/Part of the disc is missing/)
    expect(readdirSync(psx).sort()).toEqual(before)
    expect((await readFile(`${psx}/Good.bin`)).equals(beforeGood)).toBe(true)
  })

  it('refuses a path that is not a folder, with a plain sentence', async () => {
    f = await makeCard('cli card 2')
    await expect(checkFolder(`${f.games}/does-not-exist`)).rejects.toThrow(/not a folder/)
  })
})
