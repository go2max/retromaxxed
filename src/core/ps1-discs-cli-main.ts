import { checkFolder } from './ps1-discs-cli'

const folder = process.argv[2]
if (!folder) {
  process.stderr.write('Usage: node scripts/check-ps1-discs.mjs <psx folder>\nRead only. Prints one line per game and card.\n')
  process.exit(2)
}
checkFolder(folder).then(
  (lines) => {
    process.stdout.write(lines.join('\n') + '\n')
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'Could not read the folder.'}\n`)
    process.exit(1)
  }
)
