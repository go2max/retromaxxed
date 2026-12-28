// Fails when the pull request title is not in the "type(scope): summary" format.
// Reads the title from the PR_TITLE environment variable (set by the workflow).
import { checkTitle } from './release-notes-lib.mjs'

const result = checkTitle(process.env.PR_TITLE ?? '')
if (result.ok) {
  console.log(result.message)
} else {
  console.error(result.message)
  process.exit(1)
}
