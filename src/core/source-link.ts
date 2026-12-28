/** Where the handheld app's code can be read on GitHub. Fixed address; nothing in it comes from the window or a card. */
const REPO = 'https://github.com/go2max/rk3326-studio'

/**
 * The exact version this copy of the desktop app puts on a card, when the build knows its commit.
 * A copy built by hand doesn't, so it opens the project page.
 */
export function handheldSourceUrl(commit: string): string {
  return /^[0-9a-f]{40}$/.test(commit) ? `${REPO}/tree/${commit}/handheld` : REPO
}
