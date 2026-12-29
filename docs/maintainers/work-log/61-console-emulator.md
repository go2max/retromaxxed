# 61 Emulator per console: report, choice, apply

## What it does
- Handheld app, each start: writes `console-report.txt` (consoles, emulators, cores from es_systems.cfg; the
  current `<system>.emulator` and `<system>.core` from es_settings.cfg). Names only, checked on both sides.
- Desktop: shows each console with its current values; a tick box per console; preview; Save; Undo last save.
  No report: "Start the handheld once with this card". Tested label only from `data/console-core-tested.json`
  (starts empty), same system, emulator, core and handheld version.
- Handheld, each start: reads `console-cores.txt`, checks each pair against es_systems.cfg, writes both values
  of a console together or neither, with a reason. Undo and removing the choice put the old values back.

## Source (ES keys, from the owner's check of EmulationStation-fcamod)
`<system>.emulator` / `<system>.core` in es_settings.cfg; unknown falls back to the first in es_systems.cfg.
A game's own emulator/core in gamelist.xml wins; the app never touches gamelists.

## Files
- `handheld/payload/boot.sh`: section "Emulator and core for each console" (own functions). Calls after
  apply_emulator_settings. `handheld_ours` has one branch for these groups.
- `handheld/app.sh`: removal list adds the two card files.
- `src/core/console-report.ts`: parse report, check a choice, format choice file, tested note.
- `src/core/console-cores-card.ts`: card read and save (version checked, writeCard).
- `src/core/handheld.ts`: helper functions exported (no logic change).
- `src/main/handheld.ts`, `src/preload/handheld-api.ts`: `handheld:cores-read` and `handheld:cores-save`.
- `src/renderer/src/handheld/ConsoleCores.tsx`, mounted in HandheldTab.tsx.
- Tests: `test/handheld-console-cores-boot.test.ts` (11, fake root), `test/console-report.test.ts`,
  `test/console-cores.test.ts` removed (superseded). Boot test checks: a choice that fails leaves
  every file as it was; a value changed later is left alone; a game's gamelist is never touched.

## Not done or tested
- Not tried on a handheld or a real card. The keys come from the fcamod source the owner read; the
  dArkOS/ArkOS build is not checked. Check on a card: start once, set a core in the menu, compare.
- "Launches with the chosen core": needs a handheld. For #305.
- Card functions (`console-cores-card.ts`) are not unit-tested; the boot side and the pure parts are.
- Pictures (made-up report, xvfb, light 1080 and dark 640) are outside git.

## Pull request text
Not opened. Tested: 11 boot tests, report tests, tsc, build, pictures. Not tested: a real handheld.

## If this breaks, look at
`apply_console_cores` and `console_set_pair` in `handheld/payload/boot.sh`, and `saveConsoleCores`.
