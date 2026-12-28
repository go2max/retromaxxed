# Issue 125: Battery helper

- PR: #195 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/battery.ts`, `data/battery.json`, `src/renderer/src/tools/battery/tool.tsx`, `tool.css`, `test/battery.test.ts`

## What it does
Tool **Battery helper** (Handheld group). Short question list for odd readings: jumping percentage, fast drain, drain while off, sudden shutdown, will not charge, swollen/hot/leaking/smelling. Each answer gives an explanation and next steps.
- "Swollen, hot, leaking or smells" shows a safety message first and nothing that suggests using or charging the battery.
- Explains why the percentage is an estimate, and gives an overnight off-versus-sleep test (two readings kept on screen only).
- Written guidance only. Reads nothing from the card, changes nothing, works without the handheld helper.

## Decisions and why
- Each claim names a source in `data/battery.json` or is marked as advice. No invented battery lives or times.

## Not done or not tested
- Tests: `test/battery.test.ts`, 19 tests, Linux only.
- Windows and macOS not run.

## If this breaks, look at…
- Wording or safety message: `src/core/battery.ts` and `data/battery.json`. Run `test/battery.test.ts`.
