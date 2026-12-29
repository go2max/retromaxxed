# Issue 93: Cross-platform CI and draft release

## What it does
Finishes the release path that #88 and PR #300 started. Pull requests run checks and a build on Windows, macOS and Linux (`check.yml`, `package.yml`). A version tag runs the Release workflow, which builds the downloads, writes `SHA256SUMS.txt` and puts everything in ONE draft release. A person publishes it by hand.

## Files
- `docs/maintainers/release-notes.md`: adds the step to check the handheld helper version before tagging, and renumbers the steps.
- `docs/maintainers/work-log/93-release-finish.md`: this note.

## Decisions
- No workflow was changed. Each "Done when" line that could be checked by reading was already met by the merged files.
- `HELPER_VERSION` is not raised in this change. No release tag exists yet, so `handheld/` has never shipped. The rule in the release steps covers later releases.
- Checksums stay as the one `sha256sum` line in `release.yml`. It was tested on temp files (see below).
- macOS downloads are `.zip` files, not `.dmg`, as `package.yml` already builds them. The issue text says `.dmg`. Changing that is a packaging decision and was not made here.

## Not done or not tested
- No tag was pushed and no workflow was started. A real run on GitHub is still needed for the "test tag makes a draft" line.
- "Each file starts on a clean machine" is checked by the smoke tests in `package.yml` on CI, not on a clean machine.
- The YAML of all six workflow files was parsed with `js-yaml`. `actionlint` was not run.

## If this breaks, look at
- The Release workflow: `.github/workflows/release.yml`, the step that writes `SHA256SUMS.txt`.
- The version check: `check-tag` in `release.yml` compares the tag with `package.json`.
- The helper version: `HELPER_VERSION` in `src/core/handheld.ts`.
