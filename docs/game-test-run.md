# Game Test Run

Game Test Run plays a recording of button presses on a game, in a separate program, and reports what it sees:
starts, gets past the title, or stops here. This page says what is built, what was measured, and what is not
known yet.

**Status.** The engine runs the real emulator core (mGBA 0.11.0, built from its official source) in its own process,
for Game Boy and GBA. Verdicts were checked with our own test games (below).

**In the app (issue #304, in progress).** The harness is built per platform by `.github/workflows/test-run-harness.yml`
(Linux x64, Windows x64, macOS arm64 and x64), tested on the made-up games there, and packed into the downloads
(`.github/workflows/package.yml`, `electron-builder.yml` `extraResources`). The app finds it in `resources/test-run`
(packaged) or `build/test-run/<os>-<arch>` (developer run), checks its SHA-256 against `harness.sha256`
(`src/core/test-run/locate.ts`), and says "Test runs aren't available in this build" when that fails. The Tools tab
has a "Game test run" screen that shows this. `src/core/test-run/quick.ts` runs the 60-second probe on a game and
gives the plain words with the limit "Tested in mGBA on this computer, not on your handheld".

**Test this game (built).** A "Test this game" link is under each Game Boy and GBA game that is a plain file (`.gb`,
`.gba`), in the Games tab and in the Problems list. It runs the same quick test on a copy in the harness's own
process (`src/core/test-run/card-test.ts`, action `test` of `game-test-run`). Other consoles, and zipped games, get no
link. The result is a headline and up to two lines, for example "It stopped after 12 seconds" or "It started and
kept running for the first 60 seconds", then the picture's last change and the limit. It never says a game works.

**Test after copy (built, off by default).** In Add games from this computer, a tick "Test the games after the copy"
(shown only when a ready file is Game Boy or GBA) starts the same test for the games just copied, one at a time, in
the background. The copy answers first; results appear under "Tests" and are read with action `testResults`. At most
20 games per copy (the rest are listed as not tested). Code: `src/core/test-run/after-copy.ts`.

**Not built yet:** the help-level options, and a result that says whether a game clearly fails before the card is
ejected. No card is written by any of this code.

## What is built

- `src/core/test-run/rules.ts`: recording format (version 1), limits, SHA-256 check of the exact game, the
  "stuck" rule, checkpoints, and the comparison of two runs.
- `src/core/test-run/engine.ts`: runs a child process with a time limit and a heap limit, checks every line it
  sends, kills it on stop. Its own child (`engine-child.mjs`) runs a fake core for tests.
- `src/core/test-run/native.ts`: runs the native harness (below) in its own process, with the same checks, and
  gives a verdict.
- `src/core/test-run/verdict.ts`: plain verdicts, and the probe (every button, once a second).
- `tools/test-run-harness/`: the harness source (`harness.c`) and `build.sh`, which builds it from the pinned mGBA
  tag. No binary is committed.
- `test/fixtures/test-run/gb/` and `gba/`: the test games (sources and built files, see below).

## Choosing the emulator

| Candidate | Result | Why |
|---|---|---|
| `node-mgba` 0.3.2 (npm, MIT wrapper) | Not used | Its package ships prebuilt native files (`vendor/mgba-dist/lib/libmgba.so.0.11`, `native/mgba_shim.dll`) and depends on `koffi` and `sharp`, which need native builds. Installing it would run code we did not build. |
| `@thenick775/mgba-wasm` 2.7.1 (npm, MPL-2.0) | Not used | No install scripts and no runtime dependencies, but the threaded build needs a browser `Worker`. In Node it fails with `Worker is not defined`. Its input is timed by the main loop, not by frame. |
| `gba-kit` | Not found | Not in the npm registry (404). |
| mGBA 0.11.0 from source (GitHub `mgba-emu/mgba`, MPL-2.0) | **Used** | Built here from the official tag, commit `d93e4449b8b2ed334e70bd1eb629d3a4484851cb`. The build log shows no download step. Input is set per frame (`setKeys`), so presses land on exact frames. |

Build tools used: CMake 3.28, GCC, clang/llvm-mc 18 (to assemble the GBA test games), and rgbds v0.9.3 from its
GitHub tag (to assemble the Game Boy test games). rgbds is MIT; it is used only to build test games, not shipped.

## Recording format

A recording is JSON text, at most 512 KiB:

- `format`, `version` (1). Other versions are refused.
- `game`: SHA-256 of the exact file, its size, and its system (`gb` or `gba`).
- `emulator`: name and version.
- `frames`: how many frames to play (at most 10 hours at 60 frames a second).
- `presses`: a list of `{ frame, button, down }` in frame order. Buttons: A, B, SELECT, START, RIGHT, LEFT, UP, DOWN,
  R, L (R and L exist on GBA only). Frame 0 is the first frame.

A recording holds no part of the game.

## Verdicts

Each run gives one headline, always with the facts it is based on:

- **starts**: frames ran, the picture did not change yet, nothing has been stopped.
- **picture changes**: the picture moved, but no button was answered with a change.
- **gets past the title**: the picture changed within 2 seconds after Start or A, after it had been still for at
  least 2 seconds. Stopping later is shown in the same sentence.
- **stops here at N s**: the picture, the sound and the game state did not change for 10 seconds of game time,
  and **every one of the eight probe buttons** (Start, A, B, Select, Up, Down, Left, Right) was pressed in that
  window with no reaction. N is the time of the freeze.
- **can't tell**: the core stopped with an error, or the picture stopped but not every button was tried, or
  there is too little to judge.
- **Logo: always "can't tell".** The console's own boot logo is part of the BIOS, and we do not use BIOS files.
  Without a BIOS the emulator starts the game directly, so the logo is never seen.

The stuck rule and the probe are what stop a quiet title screen being called a freeze: a title that waits for
Start is not stuck while the probe presses Start, and with no presses at all it is only "can't tell".

## Measured

Machine: Linux, x86_64, Intel Xeon 2.80 GHz, 4 vCPUs, 15 GB RAM. The machine is shared with other work and its load
was not controlled, so numbers can move by about 10%. Test games: 36,000 frames each (10 minutes of game time).

| Run | Game Boy | GBA |
|---|---|---|
| Bare emulation, one process, no hashing | **3,606 frames/s** | **3,318 frames/s** |
| Bare emulation, four processes at once (each) | 1,430 to 1,469 | 2,022 to 2,118 |
| Full harness (hashes and output to /dev/null), one process | 2,076 frames/s (17.3 s) | 1,786 frames/s (20.2 s) |
| Full harness, four processes at once (each) | about 1,525 (22.8 to 23.6 s) | not measured |

- Start (load and first frame): 0.2 to 1.1 ms. These are 32 KB and about 1 KB test games; a real game is larger
  and will take longer to load. Not measured.
- Memory (peak resident): 2.9 to 3.9 MB with the test games. Real games not measured.
- 10-hour recording (2,160,000 frames), estimated from the full harness: Game Boy about 17 minutes on one process,
  about 24 minutes if four run at once; GBA about 20 minutes.
- The emulator page says 1,000 to 3,400 pictures a second. Our bare Game Boy figure is above that range and the
  GBA figure is inside it. **These test games do almost no work per frame.** Real games need more processor time, so
  expect slower numbers. Not measured on a real game.

## Test games

All are written for this repository (their sources are in `test/fixtures/test-run/`), under the repository's
GPL-3.0-only licence. They are not copies of any game and contain no BIOS.

| Game | Does |
|---|---|
| `title` | A square changes colour for 2 s, then waits. Start or A makes it green and it stays still. |
| `hang` | Changes colour for 3 s, then stops for good (`halt` on Game Boy, an endless loop on GBA). |
| `black` | Screen off. Nothing changes. |
| `crash` | Changes colour for 2 s, then runs an illegal instruction. |

## Results on the test games (probe, 60 s of game time)

| Game | Verdict | Stops at | Last picture change | Picture changes |
|---|---|---|---|---|
| GB `title` | gets past the title | (no stop) | 9.0 s (the Start press) | 6 |
| GB `hang` | stops here | 12.8 s | 2.8 s | 12 |
| GB `black` | stops here | 10.0 s | never | 0 |
| GB `crash` | stops here | 11.8 s | 1.8 s | 8 |
| GBA `title` | gets past the title, then stops here | 19.0 s | 9.0 s | 6 |
| GBA `hang` | stops here | 12.9 s | 2.9 s | 12 |
| GBA `black` | stops here | 10.0 s | never | 0 |
| GBA `crash` | stops here | 11.9 s | 1.9 s | 8 |

Also proven by tests: `title` with no button at all for 30 s is "picture changes" (not stopped); `hang` with no
button is "can't tell"; `black` for 5 s is "starts". A freeze is judged about 1 second from the time the rules
give (the test checks this).

Same recording, same results: two runs and four runs at once gave identical verdicts.

## What it cannot find

- Anything the recording does not reach. A recording is only as good as its presses.
- A freeze where the picture, sound or game state still changes (a clock on screen, a blinking cursor, music that
  keeps playing). The rule counts those as activity, so such a freeze is missed.
- A game that waits on a screen that accepts only one button and then sits still. The probe finds that the screen
  stopped, so it is called "stops here" at that point. Read it as "stops on this screen" and check it.
- Anything that needs the boot logo, or a BIOS, to be right.
- Problems that need a person to judge: wrong colours, wrong sound, a broken level.
- Bugs that only show on the handheld: other processor, other emulator version, other memory timing.
- Games we have not run. Only the four test games above were run, on Game Boy and GBA, with this emulator version.

## Limits and what is not done

- **Memory**: on Linux the harness caps its address space at 512 MB (`setrlimit`). macOS and Windows do not enforce it.
  The engine's child process has a heap limit (256 MB). Not checked on the other two systems.
- **Network**: not blocked. Node's permission flags do not block sockets, and the harness opens no sockets; nothing
  stops it by force. An operating-system sandbox is needed. Not done.
- **Files**: the harness opens the one game file it is given and no config (`mCoreInitConfig` gets a port name only,
  no file). Nothing stops it by force either; the OS does not limit it yet.
- **Windows**: the engine's child start on Windows failed in pull request #306's check, because a bare absolute
  path was given to `import()`. The fix (a file URL) is in this branch. The native harness is built and tested on
  Windows by the workflow; the result is in the run log, not in this file until it is checked.
- The native harness tests run only when `RK_TEST_RUN_HARNESS` points at a built harness, and are listed as skipped
  otherwise. The workflow sets it on all four platforms.
- **Memory on Windows and macOS**: no address-space cap in the harness (`setrlimit` is Linux only here). The app's
  child heap limit is the only cap there.
- Not built: save states, replay on several cores from save states.

## Shipping it

What shipping would take, if the owner says yes:

- **Files**: one harness per system (Linux x64, Windows x64, macOS arm64 and x64). The Linux build is 1.4 MB stripped
  and links only the C library. The other builds are not made yet.
- **Licence texts**: each staged folder has mGBA's MPL-2.0 licence (`LICENSE-mGBA.txt`) and a source note
  (`SOURCE.txt`) with the exact commit. This app's GPL-3.0-only, and the notice for rgbds (MIT, not shipped). The
  MPL-2.0 licence allows combining with GPL-3.0.
- **Who builds them for free**: GitHub's runners for public repositories, one job per platform, from the pinned tag
  and commit above, with a SHA-256 per program (`harness.sha256`).
- **Signing**: macOS blocks an unsigned program downloaded from the internet. It needs a Developer ID signature and
  notarisation from an Apple Developer account, which costs money each year. Windows warns about unsigned programs;
  a code-signing certificate removes the warning and also costs money. Linux needs no signing. The owner's accounts
  are needed for both; nothing here has been signed.
