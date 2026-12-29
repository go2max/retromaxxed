# 304: Game Test Run engine, with the real emulator

**What it does.** Runs a game in mGBA 0.11.0 (Game Boy and GBA) in its own process, presses buttons on exact
frames, and gives a plain verdict: starts, picture changes, gets past the title, stops here at N s, or can't tell.
Nothing is connected to the app yet.

**Files.**
- `src/core/test-run/rules.ts`: recording format, limits, SHA-256 check, stuck rule, checkpoints.
- `src/core/test-run/native.ts`: runs the harness, checks its output, returns a verdict.
- `src/core/test-run/verdict.ts`: the verdicts and the probe (every button, once a second).
- `src/core/test-run/engine.ts`, `engine-child.mjs`: the child-process runner (time and heap limits; checks output).
- `tools/test-run-harness/harness.c`, `build.sh`: builds the harness from the pinned mGBA tag (commit checked).
- `test/fixtures/test-run/gb/`, `gba/`: four test games each, written here (sources and built files).
- `test/test-run*.test.ts`: 26 engine tests, 14 harness tests (skipped unless `RK_TEST_RUN_HARNESS` is set).
- `docs/game-test-run.md`: choice of emulator, verdicts, measurements, limits, shipping.

**Decisions and why.**
- Built mGBA from the official source at tag 0.11.0. The npm packages were rejected: `node-mgba` ships prebuilt
  binaries; `@thenick775/mgba-wasm` needs a browser Worker and has no frame-exact input.
- A freeze is only called when all eight probe buttons were tried with no reaction. Without this, a title waiting
  for a button would be called stuck.
- The stuck rule counts picture, sound and game state. A game that keeps a clock in RAM is never "stuck": that is
  a known gap, written in the doc.
- The compile defines of the harness must equal libmgba's; otherwise the structs differ and the program crashes.
  `build.sh` reads them from the build.
- Windows fix for PR #306: the child imported the core by a bare absolute path. Now it uses a file URL.

**Not done or not tested.**
- Windows and macOS harness builds, and Windows test run. Only Linux x64 was built and tested.
- Real (non-test) games, save states, replay on several cores from save states, app screen, packaging, signing.
- Memory limit is enforced on Linux only (512 MB address space); network and file limits are not enforced by the OS.

**If this breaks, look at.**
- `harness.c` and `build.sh`: the defines line (`C_DEFINES`) and the mGBA tag/commit.
- `native.ts`: the plan text (`frames N`, `P frame bit down`) and the key bits.
- `verdict.ts`: `allTried` (eight probe buttons) and `reacts` (2 s still before, 2 s to react).
- Test games: `test/fixtures/test-run/*/` — rebuild with rgbds 0.9.3 (GB) or clang `--target=armv4t` (GBA).
