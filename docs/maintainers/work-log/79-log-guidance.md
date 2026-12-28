# 79: Emulator log viewer, guide to turning on logging

## What it does
The Logs tab reads the logs this computer can reach on the card and highlights error and warning lines. Before this change it said "No logs on this card yet" and stopped. Now, when no log is found, it also shows a short guide: how to turn on RetroArch logging, how to turn it off again, and a link to the libretro docs.

Most of the viewer was already built. This change adds only the empty-state guide and one test.

## Files
- `src/renderer/src/Logs.tsx`: new `LogGuide` component, shown when `logs.length === 0`.
- `src/renderer/src/styles.css`: `.logs-guide` and `.logs-steps` spacing.
- `test/logs.test.ts`: test that a 20 MB log opens with its newest part and error count, and that the file's size and time are unchanged.
- This note.

## Decisions and why
- The steps are RetroArch's own menu steps: Settings, Logging, Logging Verbosity, Log to File. Source: libretro docs, "Generating Logs" (docs.libretro.com/guides/generating-retroarch-logs/). The page says the logs go to the "System Events Logs directory", shown under Directory settings. The guide says the same.
- The app can't tell which system the card is for, so the guide says the menu names are the general RetroArch ones and may differ. This is the "system not known" case from the issue.
- Turning off: the guide says to turn Log to File and Logging Verbosity back off. The libretro page only says how to turn them on. Turning off is the same menu, so this is an inference.
- EmulationStation's es_log.txt has no setting in the guide. The app doesn't change it.
- The guide is text only, with no icons. It is in the component, not in a data file, because it has no rules to add to.
- No steps were added for ArkOS or other menu builds. I did not find a source for their menu names, and the brief said not to guess.

## Not done or not tested
- Menu names were not checked on a real handheld. Nothing was run on real hardware.
- The guide is not shown when logs exist but none has errors. Only the empty state shows it.
- The "Turn it off again" step is an inference (see above).
- The 20 MB test checks that the file opens and is not changed. It has no time limit, so it does not prove the app stays responsive.
- Screenshots were taken in the sample card after its three sample logs were removed in the test folder. Light at 1080 px and dark at 640 px were checked. No sideways scroll.

## If this breaks, look at
- The empty state in `src/renderer/src/Logs.tsx`: the `logs.length === 0` branch, and `LogGuide`.
- `readLogs` in `src/core/logs.ts`: if it finds a log that should be there, the guide does not show.
- The source link: if the libretro page moves, update the link in `LogGuide`.
