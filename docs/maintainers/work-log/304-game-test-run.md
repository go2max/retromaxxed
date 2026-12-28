# 304: Game Test Run engine (no screen yet)

**What it does.** Adds the engine for Game Test Run: pure rules for a press recording (format version 1,
SHA-256 check of the exact game, limits, the "stuck" rule, checkpoints) and a separate child process that
runs one emulator core with a time limit and a heap limit. Its output is checked as untrusted data.

**Files.**
- `src/core/test-run/rules.ts`: rules, limits, `StuckWatch`, checkpoints.
- `src/core/test-run/engine.ts`: parent side. Spawns the child, kills it on stop, time-out or nonsense.
- `src/core/test-run/engine-child.mjs`: child side, plain JavaScript.
- `test/test-run.test.ts` and `test/fixtures/test-run/` (a fake core, not an emulator).
- `docs/game-test-run.md`: plain-words description, measurements, what it cannot find.

**Decisions and why.**
- No emulator package is added. `node-mgba` ships native binaries. `@thenick775/mgba-wasm` (MPL-2.0) needs a
  browser `Worker` and has no frame-exact input. `gba-kit` is not on npm.
- The stuck rule uses picture, sound and game state together, so a still menu that reacts to presses is not stuck.
- "Unresponsive" is a separate result, so garbage is not reported as a freeze.
- The child runs with Node's `--permission` flag. Sockets are not blocked by it; that is stated in the docs.

**Not done or not tested.**
- No real GB or GBA game is run. Speed of a real emulator is not measured.
- No save states, no replay on several cores, no app screen, no packaging of the child script.
- Memory limit is the V8 heap only.

**If this breaks, look at.**
- `engine.ts`: how `spawn` arguments are built and how the child's lines are checked.
- `rules.ts`: `StuckWatch.see` (the stuck and unresponsive times) and `parseRecording` (the limits).
- `test/test-run.test.ts`: the fake core modes in `test/fixtures/test-run/sim-core.mjs`.
