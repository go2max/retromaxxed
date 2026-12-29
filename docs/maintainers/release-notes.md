# Release notes

Release notes are built from the commit history, then saved as a **draft** release on GitHub. Nothing is published automatically.

## Steps for a release

1. Make sure the pull requests for the release are merged into the main branch.
2. Run the **Check** workflow by hand on `main` (Run workflow). That is the one that also runs all tests on a Mac; changes are only tested on Linux and Windows.
3. Check the handheld helper version. If anything under `handheld/` changed since the previous tag (`git log --oneline <previous-tag>..HEAD -- handheld/`), raise `HELPER_VERSION` in `src/core/handheld.ts` (for example `0.1.0` to `0.1.1`). The scripts take the number from that one constant when the app is built, so they need no other edit. If no change touched `handheld/`, leave it. If there is no previous tag, the first release ships the number already in the file.
4. Write a short text for people in `docs/releases/<tag>.md`, for example `docs/releases/v1.2.0.md`. It comes first in the notes. For the very first version it stands alone.
5. Push a version tag, for example `v1.2.0`. The tag must match the version in `package.json`.
6. The **Release** workflow runs. It builds all downloads, the update files (`latest*.yml`, blockmaps, `app-update.yml`), checks them, writes `SHA256SUMS.txt`, and makes ONE draft release named after the tag. The notes come from the commits.
7. Open the draft on GitHub. Read it once as somebody new to the app would.
8. Check the entries and the **Card writing** section, then publish it by hand.

The **Release notes** workflow is started by hand only (Run workflow, with the tag name). If a published release already exists for the tag, nothing is changed.

## Libraries and bundled programs

Who: the maintainer (`@go2max`, see `.github/CODEOWNERS`).

When:

- **Every week (Monday):** Dependabot opens at most one pull request for npm and one for the workflow actions. Security updates come as soon as GitHub knows of them. Review them; the **Check** workflow runs its `npm audit` step on Linux.
- **Before each tag:** do the by-hand list below, once, and note the result in the release draft.
- **When a Dependabot security pull request arrives:** merge it or say why not in the pull request.

By hand, before each tag (nothing here is checked by a tool):

1. **Electron** (`electron` in `package.json`, a development dependency, but it is the app's runtime and ships inside every download). Compare the version with the newest security release on the Electron site. `npm audit --omit=dev` does not see it.
2. **7-Zip** (the `7za` program from the `7zip-bin` package, used to unpack archives). Run `node_modules/7zip-bin/<platform>/7za i` and compare with the newest 7-Zip release. Check that the `7zip-bin` package is still the one that carries it.
3. **electron-updater** and the other libraries in `dependencies` (listed in `package.json`): look at their release notes for security fixes.
4. Run `npm audit --omit=dev` by hand and write its summary in the release draft. A moderate finding does not stop a release; say so.

If an item needs an update that is not yet a security fix, leave it for the next weekly pull request and say so in the draft.

## Title format for pull requests

Pull requests are squash-merged, so the title becomes the commit message. The **PR title** check fails when the title does not look like this:

    type(optional scope): short summary

Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
Example: `fix(saves): keep the save list after a refresh`

Add `!` after the type (or a `BREAKING CHANGE:` line in the body) for a breaking change.

## How entries are grouped

| Section | Most likely means |
| --- | --- |
| Card writing | The commit changed files under `src/core/flash/` or `src/core/os-image.ts`, or its scope is `card`, `flash` or `write` |
| Breaking changes | `!` after the type, or a `BREAKING CHANGE:` line |
| Device support | `feat` or `fix` with scope `device`, `devices`, `compat`, `compatibility` or `handheld`, or the word "device" in the summary |
| Features / Fixes | `feat` / `fix` |
| Other changes | Everything else, including messages that do not follow the format |

Odd or empty messages never fail the job. They appear under Other changes. Merge commits are left out. Each entry links to its pull request, or to the commit when there is no pull request number.

These rules are a guess from the commit text. Check the grouping in the draft before publishing.

## Files

- `scripts/release-notes.mjs`: builds the notes from git (no packages, no network except GitHub's `gh` in the workflow)
- `scripts/release-notes-lib.mjs` and `.d.mts`: grouping and title check
- `scripts/check-pr-title.mjs`: the title check
- `.github/workflows/release-notes.yml`: draft release on tag push
- `.github/workflows/pr-title.yml`: title check on pull requests
- `test/release-notes.test.ts`: tests, including a throwaway git repository

Run the tests with `npx vitest run test/release-notes.test.ts`. To see the notes for the current history, run `node scripts/release-notes.mjs --tag HEAD`.

## Limits

- The job needs full tags. The checkout uses `fetch-depth: 0`. A shallow checkout gives wrong notes.
- Only the actions already in use (`actions/checkout`, `actions/setup-node`) are used. No third-party actions.
- The draft is created with the workflow's own token (`contents: write`). The job does not publish.
- A tag test on GitHub has not been run yet. Push a test tag only after the workflow is on the main branch, then delete the draft and the tag.
