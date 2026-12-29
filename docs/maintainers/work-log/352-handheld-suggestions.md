# 352: The handheld's likely entry, and always-asked questions

## What it does
- A list on the handheld selects its likely entry when it opens, with one reason line of 40 to 45 characters (fits 480x320). Set only from a safe source; otherwise the first entry, with no line.
- Now used by: the change-of-way menu (selects the way saved on this handheld) and the console filter (selects the console shown now, or every console).
- Adding our software and replacing a save are asked with No marked first in both ways. Before, "Do it for me" marked Yes first.
- The field list has a "Screen values" section: every dialog text in the handheld scripts. A test checks it.
- The window's model pick is selected with a reason line under it (src/renderer/src/move/StepHandheld.tsx).

## Files
- handheld/app.sh (ui_menu: MENU_DEFAULT, MENU_REASON; first_run: No first)
- handheld/screens/50-status.sh, handheld/screens/60-find-game.sh, handheld/screens/45-save-copies.sh
- test/handheld-script.test.ts, test/handheld-always-asked.test.ts, test/handheld-screen-values.test.ts, test/model-pick-window.test.ts
- docs/maintainers/filling-in.md
- Not touched: handheld/payload/boot.sh and the settings files.

## Decisions
- The likely entry is applied in both ways, not only "Let me decide": the saved answer is a safe source in both.
- `src/core/always-asked.ts` was removed: nothing used it. The always-asked rule is kept by the page marks and the handheld test.

## Not done
- Other lists (Find duplicates, Choose a copy, Choose a game, the main menu) have no safe likely entry yet, so they select the first entry.
- No real 480x320 screen was looked at; the reason lengths are counted in the test wording only.
- The console filter's likely entry has no test of its own (it uses the same ui_menu path).

## Tested
- handheld-script (incl. the two new tests), set-up-ipc, system-fill, move*, mixed-folder-2000, help-gate, handheld-screen-values, model-pick-window, always-asked: 204 pass.

## If this breaks, look at
- ui_menu in handheld/app.sh (the --default-item argument) and the MENU_* variables set in the callers.
