/*
 * Run by change-kill.test.ts in a child process, which is killed at random points. Makes one kind of change and
 * undoes it, again and again. Bundled by the test; not a test itself. argv[2] is JSON: { kind, drive }.
 */
import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { applyEdits, applyNewFiles, applyPlan, applyStreamedFiles, listChanges, planArchive, planFiles, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'
import { ADD, EDIT, UNPACK, type ChangeKind } from './change-kill-shared'

const config = JSON.parse(process.argv[2] ?? '{}') as { kind: ChangeKind; drive: Drive }

function sha(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

async function makeChange(kind: ChangeKind, drive: Drive, round: number): Promise<void> {
  const title = `kill round ${round}`
  if (kind === 'archive') {
    const plan = await planArchive(drive, ['gba/Alpha (USA).zip'])
    await applyPlan(drive, plan)
  }
  if (kind === 'files') {
    const plan = await planFiles(drive, ['gba/Beta (USA).zip', 'gba/Gamma (Europe).gba'], title)
    await applyPlan(drive, plan)
  }
  if (kind === 'edit') {
    await applyEdits(drive, {
      label: null,
      title,
      edits: [{ path: EDIT.path, next: Buffer.from(EDIT.new, 'utf8'), expectSha: sha(EDIT.old) }]
    })
  }
  if (kind === 'add') {
    await applyNewFiles(drive, [{ path: ADD.path, text: ADD.text }], title)
  }
  if (kind === 'unpack') {
    const data = Buffer.from(UNPACK.text, 'utf8')
    await applyStreamedFiles(drive, [
      { path: UNPACK.path, bytes: data.length, crc32: crc32(data), open: async () => (async function* () { yield data })() }
    ], title)
  }
}

async function main(): Promise<void> {
  for (let round = 0; ; round++) {
    await makeChange(config.kind, config.drive, round)
    // Undo the change just made, so the next round starts from the old files again.
    for (const record of await listChanges(config.drive)) {
      if (record.state !== 'undone') await undoChange(config.drive, record.id)
    }
  }
}

void main()
