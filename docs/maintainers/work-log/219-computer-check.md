# Check This Computer (issue #219)

## What it does
Before "Move to a new system" starts, and again just before a card is written, the app says for each part of
this computer: **Fine**, **Needs attention**, or **Couldn't tell**. It checks free space on each disk against what
each step needs, whether this account can write to the folders, battery power, and the 7za unpacker.
It changes nothing: no folders or files are created, the busy flag isn't taken, and each look has a 3-second limit.

## Files
- `src/core/computer-check.ts`: the decisions only. Tests: `test/computer-check.test.ts`.
- `src/main/computer-check.ts`: the looks (stat, statfs, access, battery, unpacker). Tests: `test/computer-check-look.test.ts`.
- `src/main/move.ts`: `move:computer-check`, and the repeat check inside `move:write`.
- `src/renderer/src/move/ComputerCheck.tsx`: the panel at the top of the flow.
- `src/renderer/src/move/StepWrite.tsx`: the battery question with "Write anyway".
- Plumbing and words: `src/preload/index.ts`, `useMove.ts`, `text.ts`, `styles.css`.
- `src/core/os-image.ts`: `SPACE_MARGIN` is now exported, so the check uses the unpacker's margin.

## Decisions and why
- **Estimates.** System sizes aren't in `data/systems.json`, so none are invented. Before a choice, the estimate is the
  largest `minCardBytes` (about 7.6 GB). Estimates warn only. Only known needs block a step.
- **A chosen image needs no more space.** It is already downloaded and unpacked, so its space is already gone.
- **Copy size.** "At most" the old card's games partition, until planning finishes in 3 seconds; then the real planned size.
- **Battery.** Asked only when Electron reports battery power. A desktop never does, so it is never asked.
- **Couldn't tell.** Any look that fails or times out. Also a 7za that is there without its execute bit: npm drops
  it and the app copies it before use, but this check must not copy, so it can't say whether it starts.
- **Disk identity.** The device number from `stat`; on Windows the drive letter too.
- **Where.** At the top of the flow. Opening the flow saves its progress file, so the check comes just after that.

## Not done or not tested
- Windows and macOS not tried. Separate disks are tested with fake device numbers, not two real disks.
- The 10,000-game case is not tested for this check.
- Step blocking appears in the panel only. Existing per-step checks are unchanged.

## If this breaks, look at
- Everything "Couldn't tell": `LOOK_LIMIT_MS` and `lookFolder` in `src/main/computer-check.ts`.
- Wrong disk count: the `disk` key in `lookFolder`.
- Battery asked wrongly: `lookPower` and `askPlugIn` in `decide`.
