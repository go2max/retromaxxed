/**
 * Reads the report the packaged app writes when it runs with RK3326_SELF_CHECK=1 (see src/main/self-check.ts).
 * Exits 0 only when the report says the app passed, the app ran as the expected architecture, and every expected
 * check passed. Usage: node scripts/check-self-report.cjs <report.json> <arm64|x64>
 */
const { readFileSync } = require('node:fs')

const EXPECTED = [
  'window loads',
  'sample card opens',
  '7-Zip runs',
  'helper starts in Node mode and refuses with no job',
  'writer paths are accepted'
]

const [file, arch] = process.argv.slice(2)
if (!file || !arch) {
  console.error('usage: node scripts/check-self-report.cjs <report.json> <arm64|x64>')
  process.exit(2)
}

const report = JSON.parse(readFileSync(file, 'utf8'))
const checks = Array.isArray(report.checks) ? report.checks : []
const problems = []
if (report.ok !== true) problems.push('the report does not say ok')
if (report.arch !== arch) problems.push(`the app ran as ${report.arch}, expected ${arch}`)
for (const name of EXPECTED) {
  const check = checks.find((c) => c.name === name)
  if (!check) problems.push(`missing check: ${name}`)
  else if (check.ok !== true) problems.push(`failed: ${name}: ${check.detail}`)
}

for (const check of checks) console.log(`${check.ok ? 'pass' : 'FAIL'}  ${check.name}  (${check.detail})`)
if (problems.length > 0) {
  for (const problem of problems) console.error(problem)
  process.exit(1)
}
console.log(`all ${EXPECTED.length} checks passed on ${report.platform} ${report.arch}, app ${report.version}`)
