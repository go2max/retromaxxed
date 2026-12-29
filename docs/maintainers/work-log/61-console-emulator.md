# 61 Console emulator choice: first slice (read-only)

## What it does
Reads the emulator and core lists from an EmulationStation `es_systems.cfg` text and checks a
system/emulator/core choice against them. Writes nothing. Adds a tested list that starts empty.
No screen yet.

## Files
- `src/core/console-cores.ts`: `readCoreList`, `coresOnCard`, `checkCoreChoice`.
- `src/core/console-tested.ts`: the only place that may say "tested" (needs system, emulator,
  core, version, tester).
- `data/console-core-tested.json`: empty on purpose.
- `test/console-cores.test.ts`: 7 tests.

## Findings (not verified on a card)
- ArkOS FAQ: per system, Start > Emulator Settings; per game, Select > Edit This Game's Metadata.
  https://github.com/christianhaitian/arkos/wiki/Frequently-Asked-Questions---CHI
- Cores per system are listed in `es_systems.cfg` (`<emulators><emulator><cores><core>`). dArkOS
  example: https://raw.githubusercontent.com/lcdyk0517/arkos4clone/main/rootfs/dArkOS/etc/emulationstation/es_systems.cfg
- ES reads `~/.emulationstation/es_systems.cfg`, else `/etc/emulationstation/es_systems.cfg`.
  https://github.com/Aloshi/EmulationStation (SystemData.cpp; older than ArkOS).
- NOT found in public sources: the key that stores the chosen core per system in `es_settings.cfg`,
  or whether a game's core is in `gamelist.xml`. The issue's `es_settings.cfg` claim is unconfirmed.
  No write route is built, because a guessed key is the risk the brief forbids.

## Decision
- Core list comes from `es_systems.cfg`. A damaged or missing file gives a reason, never an empty list.

## Not done or tested
- Done-when lines 1, 3 (write part), 4: not built. Line 2: data layer only, no label on screen.
- Line 3 reasons exist (`checkCoreChoice`); nothing is written.
- Real-device line (game launches with the chosen core): needs a handheld, for #305. Tests run here only.

## PR text (not opened; coordinator tests finished branches)
What: read-only core list from es_systems.cfg, checked choices, empty tested list.
Tested: test/console-cores.test.ts (7), tsc, build. Not tested: card, handheld, write.

## If this breaks, look at
`readCoreList` in `src/core/console-cores.ts`: the `<system>`/`<emulator>` regexes and the
"cut off" check.
