import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Drive } from '../src/core/types'

/** Shared test fixtures for the Saves tests: a fake card on a temp folder, and a PARAM.SFO builder. Never a real disk. */

export interface CardFixture {
  root: string
  /** The games partition folder (the card's EASYROMS). */
  games: string
  vault: string
  drive: Drive
}

export async function makeCard(name = 'Test card', label = 'EASYROMS'): Promise<CardFixture> {
  const root = await mkdtemp(join(tmpdir(), 'studio-saves-'))
  const games = join(root, label)
  await mkdir(games, { recursive: true })
  const vault = join(root, 'vault')
  await mkdir(vault, { recursive: true })
  return { root, games, vault, drive: cardOf(name, [{ label, mountPath: games }]) }
}

export function cardOf(name: string, parts: { label: string; mountPath: string }[]): Drive {
  return {
    id: 'test-card',
    name,
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: parts.map((p) => ({ label: p.label, filesystem: 'exFAT', size: 32_000_000_000, mountPath: p.mountPath }))
  }
}

/** Writes a file under `base`, making folders as needed. */
export async function put(base: string, rel: string, data: string | Buffer): Promise<string> {
  const abs = join(base, ...rel.split('/'))
  await mkdir(dirname(abs), { recursive: true })
  await writeFile(abs, data)
  return abs
}

export async function cleanup(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true })
}

/** A minimal PARAM.SFO holding one UTF-8 TITLE, laid out the way PSP writes it. */
export function paramSfo(title: string): Buffer {
  const keyBytes = Buffer.from('TITLE\0', 'latin1')
  const value = Buffer.from(title + '\0', 'utf8')
  const header = Buffer.alloc(20)
  header.write('\0PSF', 0, 'latin1')
  header.writeUInt32LE(0x101, 4)
  const keyTable = 20 + 16
  const dataTable = keyTable + keyBytes.length
  header.writeUInt32LE(keyTable, 8)
  header.writeUInt32LE(dataTable, 12)
  header.writeUInt32LE(1, 16)
  const entry = Buffer.alloc(16)
  entry.writeUInt16LE(0, 0)
  entry.writeUInt16LE(0x0204, 2)
  entry.writeUInt32LE(value.length, 4)
  entry.writeUInt32LE(value.length, 8)
  entry.writeUInt32LE(0, 12)
  return Buffer.concat([header, entry, keyBytes, value])
}
