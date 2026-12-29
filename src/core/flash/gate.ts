/**
 * The helper's gate before the first change to a card: the drive is listed again, checked against what the person
 * confirmed, then unmounted or cleared, then checked again. Shared by the image job (helper-run.ts) and the composed
 * job (compose-helper.ts), so both keep the same refusals. Nothing here is loosened from the image job's version.
 */
import type { Drive, Partition } from '../types'
import type { FlashTarget, ImageCheck } from '../move-types'
import { checkFlash, resolveForCheck, type SourceCard } from './check'
import { prepareCard, type CommandRunner } from './platform'
import type { PrepareGate } from './write'

export interface GateInput {
  platform: NodeJS.Platform
  listDrives: (platform: NodeJS.Platform) => Promise<Drive[]>
  runner: CommandRunner
  targetId: string
  targetName: string
  expectedSize: number
  partitions: Partition[]
  minCardBytes: number
  protectedPaths?: string[]
  image: Extract<ImageCheck, { ok: true }>
  source: SourceCard | null
}

/** Returns the prepare hook that writeImage and the composed writer call once the image or copy has been checked. */
export function makeGate(input: GateInput): () => Promise<PrepareGate> {
  const { platform, targetId, image, source } = input
  const target: FlashTarget = { id: targetId, name: input.targetName, size: input.expectedSize, partitions: input.partitions }
  const options = { platform, minCardBytes: input.minCardBytes, protectedPaths: input.protectedPaths }
  return async (): Promise<PrepareGate> => {
    const firstList = await input.listDrives(platform)
    const first = firstList.find((d) => d.id === targetId)
    // Not listed any more: the card was taken out (the same reason format-check uses), not a switched-off write.
    if (!first) return { ok: false, outcome: { status: 'refused', reason: 'changed' } }
    const r1 = await resolveForCheck(firstList, image, options)
    const before = checkFlash(target, r1.drives, r1.image, source, r1.options)
    if (!before.ok) return { ok: false, outcome: { status: 'refused', reason: before.reason } }

    // The first change. From here on, a failure reports cardTouched as the command left it.
    const prep = await prepareCard(platform, { id: targetId, expectedSize: input.expectedSize, partitions: first.partitions }, input.runner)
    if (!prep.ok) return { ok: false, outcome: { status: 'failed', reason: 'other', cardTouched: prep.touched } }

    // Check again after the change. Windows' Clear-Disk removes every partition, so the expected list is empty there.
    // Mounts are not compared: unmounting is what changed them.
    const afterList = await input.listDrives(platform)
    const after = afterList.find((d) => d.id === targetId)
    if (!after) return { ok: false, outcome: { status: 'failed', reason: 'card-removed', cardTouched: prep.touched } }
    let expected: FlashTarget = target
    if (platform === 'win32') {
      if (after.partitions.length !== 0) return { ok: false, outcome: { status: 'failed', reason: 'other', cardTouched: true } }
      expected = { ...target, partitions: [] }
    }
    const r2 = await resolveForCheck(afterList, image, options)
    const again = checkFlash(expected, r2.drives, r2.image, source, { ...r2.options, clearedByUs: platform === 'win32' })
    if (!again.ok) {
      if (prep.touched) return { ok: false, outcome: { status: 'failed', reason: 'other', cardTouched: true } }
      return { ok: false, outcome: { status: 'refused', reason: again.reason } }
    }
    return { ok: true, touched: prep.touched }
  }
}
