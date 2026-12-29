/**
 * Picks the helper's work for one job file, by the job's kind. helper.ts calls it with the process arguments; the
 * whole-chain test calls it in process with the same arguments and its own stand-ins for the drives and commands.
 * Overrides go to the one entry that runs (each entry takes its own deps; the rest are ignored).
 */
import { runHelper, type HelperDeps } from './helper-run'
import { runFormatHelper } from './format-helper'
import type { FormatHelperDeps } from './format-helper'
import { jobKind, FORMAT_KIND } from './format-job'
import { COMPOSED_KIND } from './compose'
import { runComposedHelper } from './compose-helper'
import { COPY_KIND } from './copy-card'
import { runCopyHelper } from './copy-helper'

export type HelperEntryOverrides = Partial<HelperDeps> & Partial<FormatHelperDeps>

export async function runHelperEntry(argv: string[], overrides: HelperEntryOverrides = {}): Promise<number> {
  if (argv.length === 1 && (await jobKind(argv[0]!)) === FORMAT_KIND) return runFormatHelper(argv, overrides)
  if (argv.length === 1 && (await jobKind(argv[0]!)) === COMPOSED_KIND) return runComposedHelper(argv, overrides)
  if (argv.length === 1 && (await jobKind(argv[0]!)) === COPY_KIND) return runCopyHelper(argv, overrides)
  return runHelper(argv, overrides)
}
