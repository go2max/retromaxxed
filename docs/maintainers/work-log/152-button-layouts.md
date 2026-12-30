# 152: Button layouts (RetroArch remap files)

## What it does
The desktop app saves a button layout for one console, folder or game. The handheld writes it as a RetroArch remap
file at start and takes back every file it wrote before. A layout is a full table of the 16 buttons, so two buttons
can't share one physical button.

## Files
- `src/core/button-layouts.ts`: names, card line format, checks, swap helper, remap file text.
- `src/core/button-layouts-card.ts`: read and save of `button-layouts.txt` on the card.
- `handheld/payload/boot.sh`: `apply_button_layouts`, journal kind `rmpnew` and its undo.
- Tests: `test/button-layouts.test.ts`, `test/handheld-button-layouts-boot.test.ts`.

## Decisions and why
- RetroArch (configuration.c): keys `input_player1_btn_<name>`, value = physical button, -1 = none. Lookup: game,
  then folder, then core. Files go in `config/remaps/<core>/`.
- A remap file the person already has is never replaced. It is reported and left alone.
- A file edited after the app wrote it is kept on undo, and the handheld says so.
- A layout that leaves Select (menu shortcut) or Start without a button is refused on the handheld. Stricter than
  "warn first".

## Not done or not tested
- The page is a plain section (no picture of the handheld from #39: that issue has no drawn picture, so a simple one is drawn).
- Not run on a handheld: the button numbers need an R36S check.
- Precedence is RetroArch's rule; tests check the files written, not RetroArch's use of them.
- Not handled: standalone emulators, sort-by-controller folders. Issue #154 (borders) is not started.

## Done when
| Line | Status | Test |
| --- | --- | --- |
| Swap for one game changes that game only | met (fake root) | "a swap for one game writes that game only..." |
| Console change applies; game remap wins | file written; precedence is RetroArch's | "a console layout is the core file..." |
| Reset restores previous behaviour | met (fake root) | "removing the layout from the card..." |
| Unreadable remap file reported, not overwritten | met for existing files | "a remap file the person already has..." |
| Picture matches the R36S, second tester | needs a real device | not met |

## If this breaks, look at
- Wrong buttons: `REMAP_BUTTONS` (button-layouts.ts) and `REMAP_NAMES` (boot.sh) must match RetroArch's order.
- No file written: `remap_write` and `is_remap_file` in boot.sh; the note in `handheld-changes.txt` on the card.
- Undo leaves a file: the `rmpnew` case in `undo_entry`.
