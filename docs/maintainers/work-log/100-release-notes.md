# Work log: release notes (#100)

**What it does.** When a version tag is pushed, a workflow reads the commits since the previous tag and creates a *draft* GitHub release with notes grouped under plain headings. Card-writing changes go at the top. A pull request title check fails when the title is not in `type(scope): summary` format.

**Files.** `scripts/release-notes.mjs` (reads git), `scripts/release-notes-lib.mjs` and `.d.mts` (grouping, title check), `scripts/check-pr-title.mjs`, `.github/workflows/release-notes.yml`, `.github/workflows/pr-title.yml`, `test/release-notes.test.ts`, `docs/maintainers/release-notes.md`.

**Decisions.**
- No changelog package. The issue asked for a tool, but the repo rule is no new packages. The grouping is about 150 lines of plain Node.
- Only `actions/checkout` and `actions/setup-node` are used, both already in the repo.
- The job only creates drafts. If a release for the tag already exists, it leaves it alone, so it cannot overwrite text from #93.
- Card writing is detected by file path first, then by scope. Paths are used because the commit text is less reliable.
- Odd messages go to Other changes. The release job never fails on message text.

**Not done or tested.**
- Not tested on GitHub: the real tag push and the draft creation. Needs a test tag.
- The "Card writing" rule is a heuristic. It was checked only on this repo's history and on test repositories.
- No tests were run on Windows or macOS runners.

**If this breaks, look at.**
- Notes are empty or wrong: `fetch-depth: 0` in `release-notes.yml`, and that tags exist on the commit.
- Grouping is off: `classify()` in `scripts/release-notes-lib.mjs`.
- Title check blocks a valid title: `STRICT` regex in the same file.
- Draft not created: the `gh release` step log; the job needs `contents: write`.
