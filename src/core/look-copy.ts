/**
 * The look of the menu, from the copy of the old card onto the new system card (issue #365, step "copy the look").
 *
 * What is copied: the tools folder (only here, from the person's own old card: a normal fill leaves tools out), the
 * BIOS files, the themes, and the settings files of the handheld folder (LOOK_STUDIO_FILES in fill-card.ts).
 * What is never copied from here: games, saves, the handheld folder's history, records and app. The handheld app is
 * added only when the person says so (asked on the page, never done here).
 *
 * Every file placed is read back against the SHA-256 stored when it was copied (checkFilled). A look that is missing
 * its themes, when the old card had them, is 'missing-themes': the card is not called ready then.
 *
 * Reads the copy file only. Writes only inside the new card's games partition (targetRoot), through the same copy loop as
 * a fill (runFill). Nothing is written to the old card.
 */
import { checkFilled, planFillFromCopy, runFill, type RunOptions } from './fill-card'

export interface LookCopyOptions {
  /**
   * Only the system card's step sets this: the tools folder comes from the person's own old card. Left false
   * everywhere else, so the normal fill's rule (tools are left out) is kept.
   */
  includeTools: boolean
  /** A copy the person had (no record beside it): read as it is, nothing written beside it. See planFillFromCopy. */
  ownCopy?: boolean
  signal?: AbortSignal
  onProgress?: NonNullable<RunOptions['onProgress']>
}

export type LookCopyResult =
  | { status: 'done'; copied: number; skipped: number; checked: number; notCopied: string[] }
  | { status: 'refused'; reason: string }
  | { status: 'stopped'; copied: number }
  | { status: 'missing-themes' }
  | { status: 'failed'; reason: string; names: string[] }

export async function copyLookFromCopy(copyFile: string, targetRoot: string, options: LookCopyOptions): Promise<LookCopyResult> {
  const plan = await planFillFromCopy(copyFile, targetRoot, { look: true, ownCopy: options.ownCopy === true })
  try {
    if (plan.refusal) return { status: 'refused', reason: plan.refusal }
    const selected = plan.sections.map((s) => s.key).filter((key) => key !== 'tools' || options.includeTools)
    const chosen = new Set(selected)
    const plannedRels = plan.jobs.filter((_, i) => chosen.has(plan.jobSection[i]!)).map((j) => j.rel)
    // The old card had themes when any of them is in the copy, even one that cannot be read whole: the new card must have one too.
    const themesInCopy = plan.sections.some((sec) => sec.key === 'themes' && sec.files > 0) || (plan.damagedEntries ?? []).some((d) => d.path.startsWith('themes/'))

    const run = await runFill(plan, { selected, signal: options.signal, onProgress: options.onProgress })
    if (run.outcome.status === 'failed') {
      if (run.outcome.reason === 'cancelled') return { status: 'stopped', copied: run.outcome.copied }
      return { status: 'failed', reason: `The look did not finish (${run.outcome.reason}).`, names: [] }
    }

    // Every file that was planned is read back from the new card and compared with its stored SHA-256.
    const check = await checkFilled(targetRoot, { expected: plannedRels, signal: options.signal })
    if (check.stopped) return { status: 'stopped', copied: run.outcome.copied }
    const plannedSet = new Set(plannedRels)
    const bad = check.rows.filter((r) => plannedSet.has(r.rel) && r.status !== 'fine')
    const missing = plannedRels.filter((rel) => !check.rows.some((r) => r.rel === rel))
    if (bad.length > 0 || missing.length > 0) {
      return {
        status: 'failed',
        reason: "Some files of the look did not read back the same, so the card is not called ready. Copy the look again.",
        names: [...bad.map((r) => r.rel), ...missing]
      }
    }
    if (themesInCopy && !check.rows.some((r) => r.rel.startsWith('themes/') && r.status === 'fine')) {
      return { status: 'missing-themes' }
    }

    // Named, not hidden: everything the look did not take, with the reason.
    const notCopied = [
      ...plan.leftOut.map((l) => `${l.rel} (${l.reason})`),
      ...(plan.damagedEntries ?? []).map((d) => `${d.path} (${d.reason})`)
    ]
    return { status: 'done', copied: run.outcome.copied, skipped: run.outcome.skipped + run.doneEarlier, checked: check.checked, notCopied }
  } finally {
    await plan.closeSource?.()
  }
}
