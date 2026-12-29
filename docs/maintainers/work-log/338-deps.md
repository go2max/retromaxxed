# Issue 338: Watch our building blocks for known security holes

## What it does

Weekly checks for npm libraries and workflow actions, a production audit on each check run (Linux), pinned actions, and a written release routine for libraries and bundled programs.

## Files

- `.github/dependabot.yml` (new): npm and GitHub Actions, weekly, one grouped pull request per ecosystem, at most one open. Default base branch.
- `.github/workflows/check.yml`: step `npm audit --omit=dev --audit-level=high`, Linux only.
- `.github/workflows/*.yml`: outside actions pinned to full commit hashes, version in a comment.
- `docs/maintainers/release-notes.md`: section "Libraries and bundled programs" (who, when, by-hand list).
- `test/dependency-watch.test.ts` (new): 4 tests.

## Decisions

- Hashes from `git ls-remote` on github.com (the GitHub API is not reachable here). They match what `release.yml` already pins for checkout, setup-node and download-artifact.
- Electron is a dev dependency, so `--omit=dev` does not see it. It is on the by-hand list, not invented into the audit.
- Audit result now: exit 0 at high. Two moderate `semver` findings via `electron-updater`; the offered fix is a major downgrade, so not taken.

## Tests and runs

- 4 pass locally. The lodash test runs a real `npm audit` (needs the audit service; fails if unreachable). Broke the audit level once: test failed, restored. tsc and build pass.
- GitHub: no new jobs; one step in the existing Linux job. Dependabot adds up to two pull requests a week, each running Check.

## Not done or not tested

- Dependabot and the new step have not run on GitHub. Electron and 7-Zip checks are by hand.

## Pull request text (not opened, per the owner's rule)

What: weekly Dependabot, Linux audit step, pinned actions, release routine.
Tested: 4 tests, tsc, build. Not tested: GitHub runs.
Done when: old-library warning met (lodash test). One grouped pull request a week met by configuration, not yet seen. Release steps name who and when, met.

## If this breaks, look at

- Audit step red: run `npm audit --omit=dev --audit-level=high` and read the advisory named.
- Pin test red: the bad `uses:` lines it prints.
- Too many Dependabot pull requests: `.github/dependabot.yml`.
