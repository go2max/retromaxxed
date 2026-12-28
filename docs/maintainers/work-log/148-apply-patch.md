# Issue 148: Apply IPS, BPS and UPS patches

- PR: #189 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/patch.ts`, `src/core/patches.ts`, `src/main/tools/patches.ts`, `src/renderer/src/tools/patches/tool.tsx`, `tool.css`, `test/patch.test.ts`, `test/patches.test.ts`

## What it does
Tool **Apply a patch to a game** (Games group). The person chooses a game file and a patch file on this computer. The app checks both, shows what the new copy will be, and only after **Save patched copy** asks where to save. It writes a new file. Never writes to a card; never changes the game or patch.
- IPS, BPS, UPS are read by hand as pure functions on buffers. Every offset is checked, loops move forward, output is capped at 256 MB before allocation.
- BPS and UPS checksums are checked before saving.
- IPS has no checksum, so the preview says the match cannot be checked.
- A game or patch inside a zip is refused with a plain sentence.
- xdelta is recognised and reported as not supported.

## Decisions and why
- Output written to a new file only; originals are never touched.

## Not done or not tested
- Not tested on Windows or macOS (tests have run on Linux only).
- No real game or real patches; no emulator on a handheld.
- Two "Done when" items are open for the card version.

## If this breaks, look at…
- Patch maths: `src/core/patch.ts`. Save and checks: `src/main/tools/patches.ts`. Run `test/patch.test.ts`.
