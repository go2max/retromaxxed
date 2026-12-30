# 152: Button layouts (RetroArch remap files)

## What it does
The desktop app saves a button layout for one console, folder or game. The handheld writes it as a RetroArch remap
file at start and takes back every file it wrote before. A layout is a full table of the 16 buttons. For one game the
person picks it from the card's games list (search by name), or the Games tab's "Button layout" link opens it.

## Files
- `src/core/button-layouts.ts`: names, card line format, checks, swap, remap text, consoles and their folders.
- `src/core/button-layouts-card.ts`: read and save of `button-layouts.txt` on the card.
- `src/renderer/src/handheld/ButtonLayouts.tsx`: the page. `button-layout-start.ts`, `Games.tsx`, `Report.tsx`: the link.
- `handheld/payload/boot.sh`: `apply_button_layouts`, journal kind `rmpnew` and its undo.
- Tests: `test/button-layouts.test.ts`, `test/handheld-button-layouts-boot.test.ts`.

## Decisions and why
- RetroArch keys `input_player1_btn_<name>`, value = physical button, -1 = none. Lookup: game, folder, core.
  Consoles and folders: data/emulators.json.
- The games list is the library call the Games tab uses. A game's name is its file name without the last extension,
  as RetroArch names remaps. A name the layout check refuses (such as one with a colon) is left out, and the page says so.
- A remap file the person already has is never replaced. A layout that leaves Select or Start without a button is refused.

## Not done or not tested
- Not run on a handheld: the button numbers need an R36S check.
- Not handled: standalone emulators. The list was checked on 191 sample games, not 10,000.

## Done when (text for the pull request)
| Line | Status | Test |
| --- | --- | --- |
| Swap for one game changes that game only | met (fake root) | "a swap for one game writes that game only..." |
| Console change applies; game remap wins | file written; precedence is RetroArch's | "a console layout is the core file..." |
| Reset restores previous behaviour | met (fake root) | "removing the layout from the card..." |
| Unreadable remap file reported, not overwritten | met for existing files | "a remap file the person already has..." |
| Picture matches the R36S, second tester | needs a real device (#305) | not met |
| Game chosen from the card's list; link from Games | met in the app (sample card) | "a console offers its own games folders..." |

## If this breaks, look at
- Wrong buttons: `REMAP_BUTTONS` (button-layouts.ts) and `REMAP_NAMES` (boot.sh) must match RetroArch's order.
- No file written: `remap_write` and `is_remap_file` in boot.sh; the note in `handheld-changes.txt` on the card.
- Undo leaves a file: the `rmpnew` case in `undo_entry`.
- A game missing from the list: `LAYOUT_CORES` and `isLayoutName`.
