# 84: Preview: say what was done when an apply stops part way

## What it does
When a plan apply stops and the moved files can't all be put back, the result now says how many files were set aside and how many were not moved. Before, it only said "some files are set aside and some aren't".

## Files
- `src/core/types.ts`: the `interrupted` outcome gets optional `moved` and `planned` counts.
- `src/core/changes.ts`: `runApply` fills the counts in every `interrupted` return.
- `src/renderer/src/Preview.tsx`: the result text uses the counts when they are there.
- `test/changes.test.ts`: the rollback-fails test now checks `moved` and `planned`. Three other `interrupted` checks use `toMatchObject`, so they still check reason and id.

## Decisions
- Counts are optional so other apply paths (which don't set them) still type-check and show the old text.
- A failure with everything put back is still `failed`, whose text already says nothing was moved.

## Not done or not tested
- The Preview text is not tested (no screen tests in this repo). The counts are checked in core only.
- Which file names were done is not listed; only counts. The History tab lists the record's files.

## If this breaks, look at
`runApply` in `src/core/changes.ts` (the three `interrupted` returns), then `Result` in `src/renderer/src/Preview.tsx`.
