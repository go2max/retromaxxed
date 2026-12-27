/**
 * Entry file for the privileged helper. Run as: <electron-or-node> helper.js <job-file>.
 * It imports nothing from Electron. Its logic is in helper-run.ts, which the tests call directly.
 */
import { runHelper } from './helper-run'

runHelper(process.argv.slice(2)).then(
  (code) => process.exit(code),
  () => process.exit(4)
)
