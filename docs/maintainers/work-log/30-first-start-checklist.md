# Issue 30: First start checklist

- PR: #188 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/first-start.ts`, `src/main/tools/first-start.ts`, `src/renderer/src/tools/first-start/tool.tsx`, `tool.css`, `data/first-start.json`, `test/first-start.test.ts`

## What it does
Tool **First start checklist** (Handheld group). Shows what to do, and what to expect, the first time a freshly flashed card starts: eject safely, click Cancel if asked to format, remove any second card, use the main slot, leave the charger unplugged unless the system's guide says otherwise, power on and wait, then add games, themes and Wi-Fi files. Has an "It didn't work" part for black screen, long wait, and a games space that did not grow.

## Decisions and why
- Steps per system are in `data/first-start.json`. Every fact names its source and the date checked.
- A step the system's guide does not cover is shown as **not known**, with general advice below.
- Unknown systems get general steps, labelled as general.
- The card is read only to suggest a system.

## Not done or not tested
- Tests: `test/first-start.test.ts`, 24 pass, Linux only.

## If this breaks, look at…
- Steps or facts: `data/first-start.json`. Logic: `src/core/first-start.ts`. Run `test/first-start.test.ts`.
