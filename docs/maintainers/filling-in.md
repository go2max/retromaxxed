# Filling in: how much the app does for you

The app asks, once, how much it should do by itself: **Do it for me** or **Let me decide**. The answer is saved in the app's data folder (`help-level.json`), and the side panel's **How much it does** setting changes it at any time. Both ways do the same checks, copies and Undo records. The choice only changes what is asked and shown.

## Rules for both ways

- **Never a guess.** A field is filled in only when the app can tell: from the card, the computer, the handheld's own report, an earlier choice, or a sensible standard. If it can't tell, it asks, in plain words.
- **Say why.** Every filled-in value shows its reason in one line, with a **Change** button that opens the normal field.
- **Never overwrite what the person typed.** Use `fillIfUntyped` (in `src/core/help-level.ts`). A filled-in value is used only while the field is empty and the person has not typed in it.
- **Always asked, in both ways:** erasing a card, deleting or replacing files, adding our software, sending anything anywhere, reading a stored password.
- **One clear Yes** before anything is changed, and **Undo** in both ways.
- **Nothing on a card before the answer.** The main process refuses every card channel until `help-level.json` holds a valid answer (see below).

## The parts (use these, don't copy them)

| Part | File | Use it for |
|---|---|---|
| `HelpLevel`, `parseHelpLevel`, `readHelpLevelFile`, `formatHelpLevelFile`, `HELP_LEVEL_WORDS` | `src/core/help-level.ts` | The two words, reading a saved answer (damaged = not answered), and the words shown for each way. |
| `fillIfUntyped(current, filled, typedByPerson)` | `src/core/help-level.ts` | Deciding whether a field may be filled in. |
| `window.studio.helpLevel.get()` / `.set(level)` | `src/preload/index.ts` → `src/main/help-level.ts` | The IPC pair. `set` rejects anything but `auto` or `technical`. |
| `useHelpLevel()` | `src/renderer/src/help-level/useHelpLevel.ts` | Reads the answer (`loaded`, `level`, `null` = not answered), changes it (`choose`), shows a failed save (`problem`). Every screen using it updates at once. |
| `<FilledIn label value reason onChange>` | `src/renderer/src/help-level/FilledIn.tsx` | A filled-in field: value, reason in one line, and a **Change** button that opens a normal text field with the same value. It calls `onChange` only when the person types. |
| `<MoreChoices title>` | `src/renderer/src/help-level/MoreChoices.tsx` | Technical choices under a plain title. Folded in "Do it for me", open in "Let me decide". Uses the native disclosure element. |

A console is a choice from a list, so the importer uses its own select rather than `<FilledIn>` (which edits text). It shows the same reason line and a **Change** button. `folderReason(from, ext, console)` in `src/core/game-import.ts` gives the reason; each planned file says where its console came from: `your-choice`, `one-console` or `same-set`.

## The answer on the handheld's card

When the handheld helper is on a card, the answer is also written to that card's `settings.conf`, as one line: `help=auto` or `help=technical`. It is written only inside the existing settings save (`saveSettings` in `src/core/handheld.ts`), and every other save carries the card's line forward unchanged. An unknown value (for example `help=someday`) reads as not answered, and the next save drops it. Nothing new is written to a card for this.

## The gate (main process)

`installHelpGate()` in `src/main/help-level.ts` wraps `ipcMain.handle`. It is called in `src/main/index.ts` before the first handler that touches a card is registered. Every channel not listed in `OPEN_BEFORE_ANSWER` throws until the question is answered. Before adding a channel to that list, check that it reads and changes nothing on a card.

`test/help-gate.test.ts` reads every `ipcMain.handle('…')` in `src/main` from the source and checks that each one is refused before the answer. A new handler is covered without any change to the test.

## Field inventory

One row per file in `src/renderer/src` that has an `<input>`, `<select>` or `<textarea>`. "Lines" are where those controls are. The columns are filled in only as far as they are true today:

- **Filled in from:** nothing is filled in automatically yet, so every field is typed by the person. This column changes when a field starts to be filled in.
- **Asked because:** the field has no filled-in value yet, so it is asked. This column changes with the first fill.
- **What it is for:** the folder (screen) the file belongs to. The label of each control is in the file itself; a per-field purpose column is not written yet.

| File | Screen | Controls | Lines | Filled in from (today) | Asked because (today) |
|---|---|---|---|---|---|
| `AppUpdateLine.tsx` | (top level) | 1 text | 66 | Typed by the person | Nothing is filled in yet |
| `Artwork.tsx` | (top level) | 1 select, 1 checkbox | 364, 378 | Typed by the person | Nothing is filled in yet |
| `BackupRestore.tsx` | (top level) | 2 select, 1 checkbox | 41, 185, 222 | The games partition a backup's saves go to: the card's partition with the same name, or the only one on the card. Shown with its reason and a Change button in "Do it for me". Which copy is newer: the card's copy is asked about (both dates shown) unless the card's date can be trusted. | A backup partition with no same-named partition on a card with several, and a save whose card copy has a date (the handheld's clock may be wrong). Both are open in "Let me decide". |
| `CardKind.tsx` | (top level) | 1 select | 73 | Typed by the person | Nothing is filled in yet |
| `Cheats.tsx` | (top level) | 4 text, 1 textarea, 1 checkbox | 120, 130, 150, 216, 277, 362 | Typed by the person | Nothing is filled in yet |
| `DeviceReport.tsx` | (top level) | 3 text, 1 textarea, 1 select | 127, 136, 140, 169, 178 | Typed by the person | Nothing is filled in yet |
| `Games.tsx` | (top level) | 4 text, 2 radio, 1 select | 161, 180, 184, 194, 204, 389, 549 | Typed by the person | Nothing is filled in yet |
| `History.tsx` | (top level) | 1 text | 147 | Typed by the person | Nothing is filled in yet |
| `ListParts.tsx` | (top level) | 1 checkbox | 66 | Typed by the person | Nothing is filled in yet |
| `Logs.tsx` | (top level) | 2 text, 1 radio, 1 checkbox | 220, 230, 283, 286 | Typed by the person | Nothing is filled in yet |
| `SaveShare.tsx` | (top level) | 1 select, 1 checkbox, 6 text, 2 textarea | 372, 466, 484, 488, 507, 511, 515, 519, 538, 542 | The game on the card a shared save goes to: the one game with the same name (tags ignored). Shown with its reason and a Change button in "Do it for me"; the Change list has every game of that console. | No game with the name, or more than one: the app can't tell, so the list is open. In "Let me decide" the list is always open. |
| `Saves.tsx` | (top level) | 2 text, 1 select | 67, 230, 319 | Typed by the person | Nothing is filled in yet |
| `StartUpRestore.tsx` | (top level) | 1 checkbox | 167 | Typed by the person | Nothing is filled in yet |
| `ThemeChoice.tsx` | (top level) | 1 radio | 59 | Typed by the person | Nothing is filled in yet |
| `help-level/FilledIn.tsx` | help-level | 1 text | 17 | Typed by the person | Nothing is filled in yet |
| `help-level/HelpLevelControl.tsx` | help-level | 1 radio | 18 | Typed by the person | Nothing is filled in yet |
| `handheld/ConsoleMenu.tsx` | handheld | 2 checkbox, 1 radio | 158, 175, 199 | Typed by the person | Nothing is filled in yet |
| `handheld/HandheldTab.tsx` | handheld | 4 checkbox, 7 text, 5 radio | 88, 94, 152, 164, 185, 203, 254, 263, 287, 339, 356, 373, 378, 397, 406, 493 | Typed by the person | Nothing is filled in yet |
| `handheld/PlayTab.tsx` | handheld | 1 select | 197 | Typed by the person | Nothing is filled in yet |
| `handheld/ProblemsList.tsx` | handheld | 1 text, 1 checkbox | 188, 213 | Typed by the person | Nothing is filled in yet |
| `handheld/RecipePanel.tsx` | handheld | 2 text, 3 select, 1 radio | 137, 154, 209, 221, 231, 242 | Typed by the person | Nothing is filled in yet |
| `handheld/SpeedPresets.tsx` | handheld | 1 checkbox | 44 | Typed by the person | Nothing is filled in yet |
| `move/StepHandheld.tsx` | move | 1 text | 89 | Typed by the person | Nothing is filled in yet |
| `move/StepStartGames.tsx` | move | 1 checkbox | 74 | Typed by the person | Nothing is filled in yet |
| `move/StepSystem.tsx` | move | 1 text, 1 checkbox | 219, 273 | Typed by the person | Nothing is filled in yet |
| `move/StepWrite.tsx` | move | 3 checkbox, 2 text | 204, 218, 290, 294, 299 | Typed by the person | Nothing is filled in yet |
| `my-cards/MyCards.tsx` | my-cards | 1 search, 1 text | 238, 416 | Typed by the person | Nothing is filled in yet |
| `tools/index.tsx` | tools | 1 text | 120 | Typed by the person | Nothing is filled in yet |
| `tools/game-picker/tool.tsx` | tools | 1 search, 3 text, 1 number, 2 checkbox | 132, 306, 352, 431, 435, 441, 447 | Typed by the person | Nothing is filled in yet |
| `tools/check-up/tool.tsx` | tools | 1 text | 194 | Typed by the person | Nothing is filled in yet |
| `tools/portmaster-install/tool.tsx` | tools | 1 text | 139 | Typed by the person | Nothing is filled in yet |
| `tools/numeric-prefixes/tool.tsx` | tools | 2 radio, 1 checkbox | 120, 124, 183 | Typed by the person | Nothing is filled in yet |
| `tools/wifi-file/tool.tsx` | tools | 2 text | 143, 161 | Typed by the person | Nothing is filled in yet |
| `tools/first-start/tool.tsx` | tools | 1 checkbox, 1 text | 39, 146 | Typed by the person | Nothing is filled in yet |
| `tools/unpack-games/tool.tsx` | tools | 1 text | 195 | Typed by the person | Nothing is filled in yet |
| `tools/find-missing-pictures/tool.tsx` | tools | 1 radio, 1 checkbox | 177, 323 | Typed by the person | Nothing is filled in yet |
| `tools/hardware-compare/tool.tsx` | tools | 1 text, 1 checkbox | 211, 587 | Typed by the person | Nothing is filled in yet |
| `tools/game-importer/tool.tsx` | tools | 1 select per file type, 1 Change button | 161, 175 | The console for a file type: the only console that uses that type (a file in a sheet's set takes the sheet's console). Shown with the reason and a Change button in "Do it for me". | A file type several consoles use (such as .zip): the app can't tell, so the person picks it. |
| `tools/verify-games/tool.tsx` | tools | 1 select, 2 radio | 255, 305, 309 | Typed by the person | Nothing is filled in yet |
| `tools/black-screen/tool.tsx` | tools | 1 radio | 53 | Typed by the person | Nothing is filled in yet |
| `tools/hotkey-card/tool.tsx` | tools | 2 radio | 124, 141 | Typed by the person | Nothing is filled in yet |
| `tools/wifi-adapters/tool.tsx` | tools | 1 text | 103 | Typed by the person | Nothing is filled in yet |
| `tools/personal-photos/tool.tsx` | tools | 2 radio, 1 checkbox | 154, 157, 227 | Typed by the person | Nothing is filled in yet |
| `tools/help-bundle/tool.tsx` | tools | 1 checkbox | 121 | Typed by the person | Nothing is filled in yet |
| `tools/screenshots/UseAsPicture.tsx` | tools | 1 search, 1 select, 2 radio | 204, 208, 220, 223 | Typed by the person | Nothing is filled in yet |
| `tools/screenshots/tool.tsx` | tools | 1 text | 224 | Typed by the person | Nothing is filled in yet |
| `tools/card-health/tool.tsx` | tools | 1 text | 183 | Typed by the person | Nothing is filled in yet |
| `tools/card-errors/tool.tsx` | tools | 1 text | 168 | Typed by the person | Nothing is filled in yet |
| `tools/edit-details/tool.tsx` | tools | 4 select, 1 search, 2 text, 1 checkbox | 270, 291, 328, 393, 405, 412, 525, 535 | Typed by the person | Nothing is filled in yet |
| `tools/menu-music/tool.tsx` | tools | 1 text | 202 | Typed by the person | Nothing is filled in yet |
| `tools/unused-media/tool.tsx` | tools | 1 text | 149 | Typed by the person | Nothing is filled in yet |
| `tools/disc-playlists/tool.tsx` | tools | 2 checkbox | 138, 161 | Typed by the person | Nothing is filled in yet |
| `tools/favorites/tool.tsx` | tools | 2 checkbox | 152, 169 | Typed by the person | Nothing is filled in yet |
| `tools/battery/tool.tsx` | tools | 2 text | 53, 63 | Typed by the person | Nothing is filled in yet |
| `tools/game-guide/AddResult.tsx` | tools | 6 text, 2 select, 3 textarea, 1 date | 79, 83, 94, 105, 109, 113, 117, 121, 125, 129, 133, 156 | Typed by the person | Nothing is filled in yet |
| `tools/game-guide/tool.tsx` | tools | 1 text | 91 | Typed by the person | Nothing is filled in yet |
| `tools/why-no-save/tool.tsx` | tools | 3 text, 2 radio, 1 checkbox, 1 select | 277, 292, 296, 301, 312, 323, 338 | Typed by the person | Nothing is filled in yet |
| `tools/tags/tool.tsx` | tools | 9 select, 3 text, 1 search, 1 checkbox | 211, 223, 239, 254, 537, 547, 617, 661, 711, 715, 744, 776, 797, 880 | Typed by the person | Nothing is filled in yet |
| `tools/collections/tool.tsx` | tools | 1 text, 2 radio, 1 select, 1 search | 255, 272, 275, 283, 299 | Typed by the person | Nothing is filled in yet |
| `tools/patches/tool.tsx` | tools | 2 text | 158, 227 | Typed by the person | Nothing is filled in yet |

## Saves and emulator per game (core rules)

The rules for the save pages and the per-game emulator are in two pure modules, and they are tested. Which screen uses which rule is in the table below: **Shared saves** (`SaveShare.tsx`) uses the game rule, and **Putting saves back** (`BackupRestore.tsx`) uses the newer-copy rule and the partition reasons. The format rule, the copy-name rule, the typed-choice rule and the per-game emulator are **not used by any screen yet**.

| Field on the page | Filled in from | Asked when | Reason said | Code |
|---|---|---|---|---|
| Which game a save belongs to | Exactly one game in the folder with the same name (tags ignored). **Used by Shared saves.** | No game matches, or the same game is under two names (see `src/core/same-title.ts`). When several share the name, the file's size and then its checksum still decide. | "Only one game in this folder has the name …" | `matchSaveToGame` in `src/core/save-fill.ts`; the size and checksum step in `pickCardGame` in `src/core/save-share.ts` |
| Format of a save (ending) | `data/save-pairs.json` for that console folder and ending | The console or ending is not listed: shown as unknown | "Saves for gba use .sav or .srm (…)" | `formatFor` in `src/core/save-fill.ts` |
| Which copy is newer | Both dates from this computer, or handheld dates later than the card's clock proof. **Used by Putting saves back**, which shows both dates and the clock warning. | A handheld date with no clock proof, or earlier than it (the clock may be wrong, e.g. 2019 and 2021 saves written in 2025), a date in the future or before 2000, or saves under a minute apart. Both dates are shown: "The handheld's clock may be wrong." | "The dates on the card say … is newer." | `newerCopy` in `src/core/save-fill.ts`; the words on the page are in `src/core/backup-restore.ts` and `BackupRestore.tsx` |
| Name for a copy | Refused if any file already has the name | Always: the old save is kept and nothing is replaced | "A file is already at this name…" | `saveTargetFree` in `src/core/save-fill.ts` |
| Typed choice | Never overwritten while the card and the game stay the same. A new game or card clears it. | — | — | `shownValue` in `src/core/save-fill.ts` |
| Emulator per game | A disc that fails `src/core/ps1-disc.ts` is reported first, with no other emulator suggested. Otherwise the game's own choice is kept, or the console's first choice in `data/emulators.json` is filled in. | A console with no list is left as it is | "The usual choice for psx in data/emulators.json is …" | `emulatorFill` in `src/core/game-fill.ts` |

Game fixes matched by file (`data/patches.json`) are not filled in yet.

**Known limit:** a card with one games partition has no partition choice to change, so the partition Change is hidden there. It is tested with two partitions in `test/backup-restore.test.ts`, not on a real card.

## If this breaks, look at

- A card opens with no answer: `installHelpGate` in `src/main/index.ts`, and the list in `OPEN_BEFORE_ANSWER`.
- The question shows again after answering: `help-level.json` in the app's data folder, and `readHelpLevelFile`.
- Polling opens a card on its own before the answer: `src/renderer/src/App.tsx`, the `answered` check in the poll.
