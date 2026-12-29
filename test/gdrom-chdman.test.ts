import { spawnSync } from 'node:child_process'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { convertDisc, scanShrink } from '../src/core/disc-shrink'
import { sampleFiles, SAMPLE_TRACKS } from './fixtures/gdrom/sample'
import { haveChdman, newCard, putSample, type Card } from './gdrom-helpers'

/*
 * chdman (MAME's tool) as the independent judge of our .chd for the made-up .gdi. Skipped when chdman isn't installed.
 * One conversion is made in beforeAll and shared by the checks.
 */


let card: Card
let ours = ''

beforeAll(async () => {
  if (!haveChdman) return
  card = await newCard()
  await putSample(card)
  const scan = await scanShrink(card.drive)
  const game = scan.games.find((g) => g.title === 'Dream Game (USA)')!
  ours = join(card.root, 'ours.chd')
  const res = await convertDisc(card.games, game.discs[0]!, ours, {})
  expect(res.ok, res.ok ? '' : res.reason).toBe(true)
}, 120_000)

afterAll(async () => {
  if (card) await rm(card.root, { recursive: true, force: true })
})

describe.runIf(haveChdman)('chdman agrees (only when chdman is installed)', () => {
  it('chdman verify accepts our .chd of the made-up .gdi', () => {
    const verify = spawnSync('chdman', ['verify', '-i', ours], { encoding: 'utf8' })
    expect(verify.status, verify.stderr + verify.stdout).toBe(0)
    expect(verify.stdout).toMatch(/Overall SHA1 verification successful/)
  }, 120_000)

  it('chdman unpacks our .chd to the same tracks, byte for byte, at the same frames', async () => {
    const dir = join(card.root, 'unpacked')
    await mkdir(dir)
    const extract = spawnSync('chdman', ['extractcd', '-i', ours, '-o', join(dir, 'back.gdi')], { encoding: 'utf8' })
    expect(extract.status, extract.stderr + extract.stdout).toBe(0)
    const sheet = (await readFile(join(dir, 'back.gdi'), 'utf8')).trim().split(/\r?\n/)
    expect(sheet[0]).toBe('3')
    const lines = sheet.slice(1).map((l) => l.split(' '))
    expect(lines.map((l) => [l[0], l[1], l[2], l[3]])).toEqual([
      ['1', '0', '4', '2352'],
      ['2', '45000', '4', '2352'],
      ['3', '45150', '0', '2352']
    ])
    const files = sampleFiles()
    for (let i = 0; i < SAMPLE_TRACKS.length; i++) {
      const got = await readFile(join(dir, lines[i]![4]!))
      expect(got.equals(files.get(SAMPLE_TRACKS[i]!.name)!), `track ${i + 1}`).toBe(true)
    }
  }, 120_000)

  it('our metadata and checksums are the ones chdman writes for the same .gdi', () => {
    const theirs = join(card.root, 'theirs.chd')
    const made = spawnSync('chdman', ['createcd', '-i', join(card.games, 'dreamcast', 'Dream Game (USA).gdi'), '-o', theirs], { encoding: 'utf8' })
    expect(made.status, made.stderr).toBe(0)
    const pick = (text: string) =>
      text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => /^TRACK:|^SHA1:|^Data SHA1:/.test(l))
        .map((l) => l.replace(/\.$/, ''))
    const mine = pick(spawnSync('chdman', ['info', '-i', ours, '-v'], { encoding: 'utf8' }).stdout)
    const others = pick(spawnSync('chdman', ['info', '-i', theirs, '-v'], { encoding: 'utf8' }).stdout)
    expect(mine.length).toBeGreaterThan(0)
    expect(mine).toEqual(others)
  }, 120_000)
})
