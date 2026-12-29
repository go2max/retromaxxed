# 113: Chip check: test that it writes nothing to the card

## What it does
The chip check reads the start-up folder (device tree files and boot settings) and says RK3326, another chip, or unknown. This change adds tests that prove reading changes nothing.

## Files
- `test/chip-check.test.ts`: a tree snapshot (every name, size, modified time and content). Two tests: a normal card with a device tree, boot settings and an unknown file; and a card with a damaged device tree. The snapshot must be the same before and after.

## Decisions
- The snapshot covers content and modified time. It does not cover access time, which the operating system may change on read. Not tested.
- No app code changed: the check already writes nothing (confirmed by the new tests).

## Not done or not tested
- "Identified within a few seconds of insertion" needs a real card and handheld. Not tested here.
- USB detection of the handheld is not part of this change.

## If this breaks, look at
`scanBoot` in `src/core/scan.ts`. If a new write appears there, the snapshot test fails and names nothing else; compare the two snapshots in the test.
