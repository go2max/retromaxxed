import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as changes from '../src/core/changes'
import type { Drive } from '../src/core/types'

const SOURCE = readFileSync(join(__dirname, '..', 'src', 'core', 'changes.ts'), 'utf8')

/** Every top-level function of changes.ts with its body: from its line to the next top-level declaration. */
function topLevelFunctions(): Array<{ name: string; exported: boolean; body: string }> {
  const starts = [...SOURCE.matchAll(/^(export )?(?:async )?function (\w+)/gm)]
  const boundary = /^(?:export |function |async function |const |let |interface |type |class |\/\*\*)/gm
  return starts.map((m) => {
    boundary.lastIndex = m.index! + m[0].length
    const next = boundary.exec(SOURCE)
    return { name: m[2]!, exported: m[1] !== undefined, body: SOURCE.slice(m.index!, next ? next.index : SOURCE.length) }
  })
}

const WRITE_CALL = /\b(writeFile|rename|rm|rmdir|unlink|mkdir|copyFile|symlink|appendFile|truncate)\(/

const pictureEdit = () => ({ path: 'roms/gba/images/x.png', next: Buffer.from(''), expectSha: null })
const pairEdits = () => [{ path: 'roms/gba/gamelist.xml', next: Buffer.from(''), expectSha: 'a'.repeat(64) }, pictureEdit()]

// Every exported function that writes to a card, and the call that a swapped card must be refused by.
const WRITERS: Record<string, (d: Drive) => Promise<unknown>> = {
  applyPlan: (d) => changes.applyPlan(d, { id: 'unknown-plan', title: 't', steps: [], bytes: 0, skipped: [] }),
  applyEdits: (d) => changes.applyEdits(d, { label: null, title: 't', edits: [] }),
  applyHandheldEdits: (d) => changes.applyHandheldEdits(d, { title: 't', edits: [] }),
  applyNewFiles: (d) => changes.applyNewFiles(d, [], 'r'),
  applyStreamedFiles: (d) => changes.applyStreamedFiles(d, [], 'r'),
  applyThemeFiles: (d) => changes.applyThemeFiles(d, [], 'r'),
  applySaves: (d) => changes.applySaves(d, [], 'r'),
  applyBootFiles: (d) => changes.applyBootFiles(d, [], 'r'),
  applyToolFiles: (d) => changes.applyToolFiles(d, [], 'r', () => {}),
  applyCommunityToolFile: (d) => changes.applyCommunityToolFile(d, { name: 'x.sh', sha256: 'a'.repeat(64), data: Buffer.alloc(0), expectBefore: null }, ['x.sh'], 'r', () => {}),
  applyRename: (d) => changes.applyRename(d, { label: null, title: 't', moves: [], edits: [] }),
  applyCheatFile: (d) => changes.applyCheatFile(d, { label: null, title: 't', edit: pictureEdit() } as never),
  // The picture writers check the shape of their options first, so the options here have the right shape.
  applyPictureEdits: (d) => changes.applyPictureEdits(d, { label: null, title: 't', edits: pairEdits() } as never),
  applyPictureNewList: (d) =>
    changes.applyPictureNewList(d, { label: null, title: 't', edits: [{ ...pictureEdit(), path: 'roms/gba/gamelist.xml', expectSha: null }, pictureEdit()] } as never),
  applyPictureBatch: (d) => changes.applyPictureBatch(d, { label: null, title: 't', edits: [pictureEdit()] } as never),
  applyPictureResize: (d) =>
    changes.applyPictureResize(d, { label: null, title: 't', edits: [{ ...pictureEdit(), path: 'roms/gba/images/x.png', expectSha: 'b'.repeat(64) }] } as never),
  snapshotModelFiles: (d) => changes.snapshotModelFiles(d, { id: 'p', mountPath: '/nowhere' } as never, [], 'r'),
  undoChange: (d) => changes.undoChange(d, '20260101-000000-abcdef'),
  undoGroup: (d) => changes.undoGroup(d, '0123456789abcdef'),
  freeSpace: (d) => changes.freeSpace(d, '20260101-000000-abcdef', 'DELETE'),
  finishModelFiles: (d) => changes.finishModelFiles({ id: 'x', title: 't', createdAt: '', root: '/nowhere', steps: [], created: [] }, d)
}

describe('every writing function of changes.ts passes the one gate', () => {
  it('every exported function that writes, directly or through a private writer, goes through exclusive(drive, …)', () => {
    const all = topLevelFunctions()
    const privateWriters = all.filter((f) => !f.exported && WRITE_CALL.test(f.body)).map((f) => f.name)
    const writesDirectlyOrViaPrivate = (body: string) =>
      WRITE_CALL.test(body) || privateWriters.some((name) => new RegExp(`\\b${name}\\(`).test(body))
    const exported = all.filter((f) => f.exported)
    const writing = exported.filter((f) => writesDirectlyOrViaPrivate(f.body)).map((f) => f.name)
    const gated = exported.filter((f) => /exclusive(<[^>]*>)?\(\s*drive,/.test(f.body)).map((f) => f.name)
    expect(writing.filter((name) => !gated.includes(name))).toEqual([])
    for (const name of writing) expect(Object.keys(WRITERS), `${name} has no swapped-card test`).toContain(name)
  })

  it('every listed writer refuses a card that is not the one listed, with the reason other-card', async () => {
    const orig: Drive = {
      id: 'slot-1',
      name: 'Card',
      size: 16_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 16_000_000_000, mountPath: null, volumeId: 'serial:AAAA' }]
    }
    const swapped: Drive = { ...orig, partitions: orig.partitions.map((p) => ({ ...p, volumeId: 'serial:BBBB' })) }
    changes.noteListedCard(orig)
    await changes.readChanges(orig)
    for (const [name, call] of Object.entries(WRITERS)) {
      const result = (await call(swapped)) as { status?: string; reason?: string } | null
      // The model snapshot answers null (it has no outcome to carry a reason); it records nothing.
      if (name === 'snapshotModelFiles') expect(result, name).toBeNull()
      else expect(result, name).toMatchObject({ status: 'failed', reason: 'other-card' })
    }
  })
})
