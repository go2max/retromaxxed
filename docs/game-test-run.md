# Game Test Run

Game Test Run replays a recording of button presses on a game, in a separate program, and reports when the game
freezes. This page says what the engine does now, what it measured, and what it cannot find.

**Status: the engine and the rules are built and tested. No emulator is installed yet, so no real game has been run.**

## What is built

- `src/core/test-run/rules.ts`: the recording format (version 1), the limits, the SHA-256 check of the exact game,
  the "stuck" rule, checkpoints, and the comparison of two runs.
- `src/core/test-run/engine.ts`: starts the engine in its own process, with a time limit, no network use,
  and no file access beyond the game bytes and the core it is given. Stops it cleanly. Checks everything it
  receives as untrusted data.
- `src/core/test-run/engine-child.mjs`: the child process. It loads one emulator core and sends back a short
  line of hashes per frame.

## Recording format

A recording is a small JSON text, at most 512 KiB, with:

- `format` and `version` (version 1). Other versions are refused.
- `game`: the SHA-256 of the exact file, its size and its system (`gb` or `gba`).
- `emulator`: name and version of the emulator used.
- `frames`: how many frames to play (at most 10 hours at 60 frames a second).
- `presses`: a list of `{ frame, button, down }`, in frame order. Buttons: A, B, SELECT, START, RIGHT, LEFT, UP,
  DOWN, R, L. Frame 0 is the first frame of the game.

A recording holds no part of the game.

## The "stuck" rule

Game time is counted in frames at 60 a second. Each frame, the core reports a hash of the picture, of the sound
and of the game state (memory and processor). The run is **stuck** when none of the three changes for
10 seconds of game time. The stuck frame is the last change plus 10 seconds.

A still menu is not stuck when a press changes the game state, because the state changes. A menu that does not
react to presses at all, and makes no sound, looks stuck. That is by design: the rule can't tell a menu that is
waiting from a freeze.

The weaker signal **unresponsive** means the picture or sound still moves, but presses have not changed the game
state for 10 seconds. It is reported separately and is not called a freeze.

## Checkpoints

A checkpoint is the picture hash every minute of game time. The same recording on the same game gives the same
checkpoints. Two runs can be compared; the first checkpoint where they differ is reported.

## Results

- `passed`: played to the last frame, not stuck.
- `stuck`: frozen, with the frame where the rule says so.
- `unresponsive`: presses did nothing for 10 seconds.
- `failed`, with a reason: refused recording, too large, wrong size, wrong SHA-256, no emulator installed,
  core error, engine sent nonsense, timed out, or stopped.

## Measured

Measured on this computer: Linux, x86_64, Intel Xeon 2.80 GHz, 4 cores, 15 GB memory, Node 22.24.

- Harness only, with a fake core that does almost no work: about 157,000 frames a second with one process,
  and about 134,000 frames a second each with two processes at once. This is the speed of the checking code,
  **not** the speed of an emulator.
- A 10-hour recording is 2,160,000 frames. The harness alone needs about 14 seconds for it.
- **GB and GBA emulator speed: not measured.** No emulator is installed, so the time for a real game is unknown.

## Emulator candidates

| Candidate | Result | Why |
|---|---|---|
| `node-mgba` 0.3.2 | Rejected | Ships prebuilt native files (`libmgba.so`, `mgba_shim.dll`) of unknown build. Depends on `koffi` and `sharp`, which need native builds, so it would need rebuilding for Electron. The wrapper is MIT, the bundled libmgba is MPL-2.0. |
| `@thenick775/mgba-wasm` 2.7.1 | Not usable yet | MPL-2.0 (fits GPL-3.0 as a combined work). WebAssembly, one file set, no install scripts, no runtime dependencies. But its threaded build needs a browser `Worker`. Loading it in Node failed with `Worker is not defined`. Its input is timed by the main loop (`buttonPress`), and no frame-exact press API is listed. |
| `gba-kit` | Not found | Not in the npm registry (404). |
| mGBA libretro core | Not tried | Needs a native build from source. Left for a later PR. |

Nothing was downloaded into the app and nothing was installed for this work.

## What it cannot find

- Anything the recording does not reach. A recording is only as good as the presses in it.
- A freeze that still changes the picture, sound or state (a clock, a blinking cursor, a slow scroll that never
  stops). Those count as activity.
- Garbage that looks like activity. A game that jumps into noise is not called stuck; it may show as unresponsive,
  and only if presses are in the recording.
- Bugs that only show on the handheld: other processor, other emulator version, other memory timing.
- Anything on a system other than GB and GBA. Other systems are not supported by the format.
- Problems that need a person to judge: wrong colours, bad sound, a wrong level layout.

## Not included

- No game files, BIOS files, save states, pictures or game memory are shared or stored.
- The engine is not yet connected to the app's Tools tab and is not packaged. Before it ships, the child script
  must be copied next to the app's build, because the path is taken from this file's location.
- The memory limit is the child's JavaScript heap limit (256 MB by default). Memory used outside the heap is not
  limited here.
- The no-network rule is not enforced by this code. Node's permission flags block files and child processes; they
  do not block sockets. Network blocking needs an operating system sandbox, not done yet.
- Replay from save states on several cores is not built. It needs a core that can save and load states.
