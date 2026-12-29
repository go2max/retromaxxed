/**
 * Entry file for the privileged helper. Run as: <electron-or-node> helper.js <job-file>.
 * It imports nothing from Electron. Its logic is in helper-run.ts (write jobs), format-helper.ts (format jobs),
 * compose-helper.ts and copy-helper.ts; helper-dispatch.ts picks one by the job's kind.
 */
import { runHelperEntry } from './helper-dispatch'

runHelperEntry(process.argv.slice(2)).then(
  (code) => process.exit(code),
  () => process.exit(4)
)
