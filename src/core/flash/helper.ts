/**
 * Entry file for the privileged helper. Run as: <electron-or-node> helper.js <job-file>.
 * It imports nothing from Electron. Its logic is in helper-run.ts (write jobs) and format-helper.ts (format jobs),
 * which the tests call directly. The job's "kind" decides which one runs.
 */
import { runHelper } from './helper-run'
import { runFormatHelper } from './format-helper'
import { jobKind } from './format-job'
import { FORMAT_KIND } from './format-job'
import { COMPOSED_KIND } from './compose'
import { runComposedHelper } from './compose-helper'
import { COPY_KIND } from './copy-card'
import { runCopyHelper } from './copy-helper'

async function main(argv: string[]): Promise<number> {
  if (argv.length === 1 && (await jobKind(argv[0]!)) === FORMAT_KIND) return runFormatHelper(argv)
  if (argv.length === 1 && (await jobKind(argv[0]!)) === COMPOSED_KIND) return runComposedHelper(argv)
  if (argv.length === 1 && (await jobKind(argv[0]!)) === COPY_KIND) return runCopyHelper(argv)
  return runHelper(argv)
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  () => process.exit(4)
)
