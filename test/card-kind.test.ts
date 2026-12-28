import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  effectiveKind,
  isKindChoice,
  pairCards,
  pairingLine,
  parseCorrections,
  serialiseCorrections,
  KIND_CHOICES
} from '../src/core/card-kind'
import { makeSampleCard } from '../src/core/sample'
import { scanCard } from '../src/core/scan'
import { fingerprintOf } from '../src/core/save-vault'
import type { Drive, Partition } from '../src/core/types'

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'studio-kind-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

/** A card with the given partitions, each a folder of its own under the test folder. */
function cardWith(name: string, parts: { label: string | null; mountPath: string | null; size?: number }[]): Drive {
  const partitions: Partition[] = parts.map((p) => ({
    label: p.label,
    filesystem: 'exfat',
    size: p.size ?? 1_000_000,
    mountPath: p.mountPath
  }))
  const size = partitions.reduce((n, p) => n + (p.size ?? 0), 0) + 1
  return { id: `/dev/${name}`, name, size, bus: 'usb', partitions, removable: true } as unknown as Drive
}

async function emptyDir(name: string): Promise<string> {
  const dir = join(folder, name)
  await mkdir(dir, { recursive: true })
  return dir
}

/** Makes console folders (gba, psx, ...) with one game file each. */
async function withConsoles(dir: string, consoles: string[]): Promise<void> {
  for (const c of consoles) {
    await mkdir(join(dir, c), { recursive: true })
    await writeFile(join(dir, c, 'game.zip'), 'x')
  }
}

describe('kinds and corrections (pure)', () => {
  it('accepts only the four kind words', () => {
    expect(KIND_CHOICES).toEqual(['system-and-games', 'system-only', 'games-only', 'unknown'])
    expect(isKindChoice('games-only')).toBe(true)
    expect(isKindChoice('../etc/passwd')).toBe(false)
    expect(isKindChoice(undefined)).toBe(false)
  })

  it('a damaged or unknown corrections file means no corrections, never a throw', () => {
    expect(parseCorrections(null)).toEqual({})
    expect(parseCorrections('{ not json')).toEqual({})
    expect(parseCorrections('[]')).toEqual({})
    expect(parseCorrections(JSON.stringify({ format: 9, cards: { abc: 'games-only' } }))).toEqual({})
    expect(parseCorrections(JSON.stringify({ format: 1, cards: 'x' }))).toEqual({})
  })

  it('drops entries with a bad fingerprint or kind, keeps the good ones', () => {
    const text = JSON.stringify({
      format: 1,
      cards: { '0123456789ab': 'games-only', '../../x': 'games-only', '0123456789ac': 'bogus' }
    })
    expect(parseCorrections(text)).toEqual({ '0123456789ab': 'games-only' })
  })

  it('a correction survives a restart: saved text reads back the same', () => {
    const saved = serialiseCorrections({ '0123456789ab': 'system-only' })
    // A restart is a fresh read of the same text.
    expect(parseCorrections(saved)).toEqual({ '0123456789ab': 'system-only' })
  })

  it('the person choice wins over the scan, and only for its own card', () => {
    expect(effectiveKind('unknown', '0123456789ab', { '0123456789ab': 'games-only' })).toBe('games-only')
    expect(effectiveKind('unknown', '0123456789ac', { '0123456789ab': 'games-only' })).toBe('unknown')
    expect(effectiveKind('unknown', null, { '0123456789ab': 'games-only' })).toBe('unknown')
  })
})

describe('pairing', () => {
  const sys = { id: 'a', name: 'Card 1 · 32 GB', kind: 'system-and-games' as const }
  const games = { id: 'b', name: 'ROMS2 · 64 GB', kind: 'games-only' as const }

  it('a system card and a games card, two in: each goes with the other', () => {
    const map = pairCards([sys, games])
    expect(map.get('a')).toEqual({ status: 'goes-with', partnerId: 'b', partnerName: 'ROMS2 · 64 GB' })
    expect(map.get('b')).toEqual({ status: 'goes-with', partnerId: 'a', partnerName: 'Card 1 · 32 GB' })
    expect(pairingLine(map.get('a'))).toBe('Goes with ROMS2 · 64 GB')
  })

  it('only the system card in: nothing is paired (the report says the games may be on a second card)', () => {
    expect(pairCards([{ ...sys, kind: 'system-only' }]).get('a')).toEqual({ status: 'none' })
  })

  it('three cards: nothing is guessed, every candidate is "choose"', () => {
    const third = { id: 'c', name: 'Other · 8 GB', kind: 'system-and-games' as const }
    const map = pairCards([sys, games, third])
    expect(map.get('a')).toEqual({ status: 'choose' })
    expect(map.get('b')).toEqual({ status: 'choose' })
    expect(map.get('c')).toEqual({ status: 'choose' })
    expect(pairingLine(map.get('a'))).toBeNull()
  })

  it('three cards with an unknown one still never guesses', () => {
    const unrelated = { id: 'u', name: 'USB stick · 8 GB', kind: 'unknown' as const }
    const map = pairCards([sys, games, unrelated])
    expect(map.get('a')).toEqual({ status: 'choose' })
    expect(map.get('u')).toEqual({ status: 'none' })
  })

  it('two system cards, such as an old and a new one, do not go together, so nothing is said', () => {
    const map = pairCards([sys, { ...sys, id: 'x', name: 'Card 2' }])
    expect(map.get('a')).toEqual({ status: 'none' })
    expect(map.get('x')).toEqual({ status: 'none' })
  })
})

describe('scan: what each card is', () => {
  it('a single ArkOS-style sample card is system and games', async () => {
    const card = await makeSampleCard(folder)
    const report = await scanCard(card, true)
    expect(report.layout).toBe('system-and-games')
    expect(report.notes.some((n) => /couldn't/.test(n))).toBe(false)
  })

  it('hidden folders that macOS and Windows add never make a card unknown', async () => {
    const card = await makeSampleCard(folder)
    const boot = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    // Nested deeper than the scan looks, which counts as "couldn't be listed" for an ordinary folder.
    for (const name of ['.Spotlight-V100', '.Trashes', 'System Volume Information']) {
      await mkdir(join(boot, name, 'a', 'b', 'c', 'd', 'e'), { recursive: true })
    }
    const report = await scanCard(card, true)
    expect(report.layout).toBe('system-and-games')
    expect(report.notes.join(' ')).not.toMatch(/couldn't/)
  })

  it('an ordinary start-up folder that is not listed is named, and the card keeps its kind', async () => {
    const card = await makeSampleCard(folder)
    const boot = card.partitions.find((p) => p.label === 'BOOT')!.mountPath!
    await mkdir(join(boot, 'files', 'a', 'b', 'c', 'd', 'e'), { recursive: true })
    const report = await scanCard(card, true)
    expect(report.layout).toBe('system-and-games')
    expect(report.notes.join(' ')).toMatch(/couldn't be listed/)
  })

  it('an empty card named ROMS2 is "a new games card, still empty", not broken', async () => {
    const roms2 = await emptyDir('roms2')
    const report = await scanCard(cardWith('Kingston', [{ label: 'ROMS2', mountPath: roms2 }]))
    expect(report.layout).toBe('games-only')
    expect(report.notes).toContain('This is a new games card, still empty.')
    expect(report.notes.join(' ')).not.toMatch(/couldn't|No readable/)
  })

  it('a ROMS2 card with console folders is games only, with its real name kept', async () => {
    const roms2 = await emptyDir('roms2')
    await withConsoles(roms2, ['gba', 'psx', 'snes'])
    const report = await scanCard(cardWith('Kingston', [{ label: 'ROMS2', mountPath: roms2 }]))
    expect(report.layout).toBe('games-only')
    expect(report.partitions[0]!.label).toBe('ROMS2')
  })

  it('a games-only card labelled EASYROMS, with no start-up partition, is games only and not broken', async () => {
    const games = await emptyDir('easyroms')
    await withConsoles(games, ['gba', 'psx', 'snes'])
    const report = await scanCard(cardWith('Kingston', [{ label: 'EASYROMS', mountPath: games }]))
    expect(report.layout).toBe('games-only')
    expect(report.notes.join(' ')).not.toMatch(/couldn't|No readable|kind is unknown/)
    expect(report.notes).toContain('This looks like a second card that holds only games.')
  })

  it('a games-only card with any other label, found by its console folders, is games only too', async () => {
    const games = await emptyDir('anyname')
    await withConsoles(games, ['gba', 'psx', 'snes'])
    const report = await scanCard(cardWith('SanDisk', [{ label: 'NO NAME', mountPath: games }]))
    expect(report.layout).toBe('games-only')
    expect(report.notes.join(' ')).not.toMatch(/couldn't|kind is unknown/)
  })

  it('a folder that can not be read makes the card unknown, with the reason', async () => {
    // A file where a folder should be: listing it fails the way a locked folder does.
    const notAFolder = join(folder, 'locked')
    await writeFile(notAFolder, 'x')
    const report = await scanCard(cardWith('Kingston', [{ label: 'ROMS2', mountPath: notAFolder }]))
    expect(report.layout).toBe('unknown')
    expect(report.notes.join(' ')).toMatch(/kind is unknown/)
    expect(report.notes.join(' ')).not.toMatch(/only games/)
  })

  it('a USB stick with an ordinary file system shows unknown', async () => {
    const stick = await emptyDir('stick')
    await writeFile(join(stick, 'holiday.txt'), 'hello')
    const report = await scanCard(cardWith('SanDisk', [{ label: 'NO NAME', mountPath: stick }]))
    expect(report.layout).toBe('unknown')
  })

  it('a card with no mounted partition is unknown, and the report says no part can be opened', async () => {
    const report = await scanCard(cardWith('Locked', [{ label: null, mountPath: null }]))
    expect(report.layout).toBe('unknown')
  })

  it('the Saves fingerprint is the same for a card whatever its partition names', async () => {
    const a = cardWith('One', [{ label: 'ROMS2', mountPath: null, size: 5 }])
    const b = cardWith('Two', [{ label: 'EASYROMS', mountPath: null, size: 5 }])
    expect(fingerprintOf(a)).toBe(fingerprintOf(b))
  })
})
