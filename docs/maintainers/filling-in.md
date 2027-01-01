# Filling in: how much the app does for you

The app asks, once, how much it should do by itself: **Do it for me** or **Let me decide**. The answer is saved in the app's data folder (`help-level.json`), and the **How much it does** setting in Settings (at the bottom left) changes it at any time. Both ways do the same checks, copies and Undo records. The choice only changes what is asked and shown.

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
| `roomCheck(cardBytes, freeBytes)` | `src/core/backup-room.ts` | Backup first: whether the place has room (the card's full size, the most a backup can need). Unknown is never "enough". |
| `cardRoles(cards)` | `src/core/card-roles.ts` | Old card (system found) and new card (empty), only from facts. Otherwise "ask", with the take-out help for two cards that look alike. |
| `cardPlanFor(warnings)` | `src/core/games-card-plan.ts` | One card or two, and the name ROMS2 for a second card, read from the system's own warnings ("second SD card"). |
| `setUpStart(ids)` | `src/core/set-up.ts` | The steps in order, and the start: never picks a card, even with one. |
| `pickModel(folders, board)` | `src/core/models.ts` | Handheld model: picked only when board and screen both match exactly one folder. Otherwise the list. |
| `decideSystemFill(input)` | `src/core/system-fill.ts` | Step 2 (which system): fills in the one confirmed, tested system for a known board, and clears a filled-in choice when the card's board changes. Never replaces a choice the person made. The main process passes in `autoFill` (from the answer); this file never reads the answer. |
| `autosaveToInstall(cardChoices, chosen)` · `autosaveLineShown(report, dismissed)` | `src/core/autosave-offer.ts` | "Write in-game saves to the card" (#383). A new card (no handheld app, no save setting on the card) gets **every minute** as a filled-in value, with the reason *so a flat battery loses at most a minute* and a **Change** button (off, every minute, every 5, every 10). It is sent with the handheld app's install only on a yes; a setting already on the card wins. Older cards get one quiet line on the Saves tab only when the handheld's report says saves are written on closing; **Not for this card** is kept per card in the app's data folder. |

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
| `Games.tsx` | (top level) | 4 text, 2 radio, 1 select, 1 checkbox | 161, 180, 184, 194, 204, 389, 549, 432, 652 | Typed by the person for search. Duplicates: the copy to keep, from the first rule that tells the copies apart (a save, the only whole copy, the region you prefer, the region order, a newer revision, a verified dump), with that reason in one line | Nothing to keep by a rule: a tie (the app finds no difference), so no copy is suggested and the person picks |
| `ArtPictureChange.tsx` | (top level) | 3 radio, 4 number | 365, 374 | Crop, Do it for me: the middle part in the screen's 4:3 shape (the card's screen when it is read and is 4:3), or the whole picture when it already has that shape. When the card's screen isn't 4:3, the person chooses. Shown with the reason and a Change button | Crop, Let me decide: all parts shown, with the same part checked and its reason. A picture whose size can't be read: the person chooses the part to keep |
| `History.tsx` | (top level) | 1 text | 147 | Typed by the person | Nothing is filled in yet |
| `ListParts.tsx` | (top level) | 1 checkbox | 66 | Typed by the person | Nothing is filled in yet |
| `Logs.tsx` | (top level) | 2 text, 1 radio, 1 checkbox | 220, 230, 283, 286 | Typed by the person | Nothing is filled in yet |
| `tools/check-up/SafeCheck.tsx` | tools | 3 checkbox (technical only) | 1 per kind | Nothing is filled in. In "Do it for me" all three kinds are checked, in order, and that is said in one line | Never filled in: "Let me decide" ticks which kinds to check, and the person ticks them |
| `tools/start-up-check/tool.tsx` | tools | 1 checkbox ("This copy was made from this card.") | shown only when the copy's volume serial can't be compared | Nothing is filled in. The app never ticks it: the person ticks it, once for the plan, and only when the app can't tell the copy's card | Never filled in: the person must tick it; without the tick, Yes is refused |
| `tools/deleted-recovery/tool.tsx` | tools | 1 checkbox per file found | 1 per file | Nothing is filled in. The person ticks each file to keep, and chooses the new folder the copies go into | Never filled in: every file is ticked by the person. |
| `safe-files/SafeFilesSettings.tsx` | safe-files | 1 password text | 1 / — | Nothing is filled in. The key is typed once and never shown again | Always typed by the person. The app never fills in a key **Always asked** (password): no suggestion in either way. |
| `SaveShare.tsx` | (top level) | 1 select, 1 checkbox, 6 text, 2 textarea / 1 checkbox, 6 text, 2 textarea | 372, 466, 484, 488, 507, 511, 515, 519, 538, 542 / 366, 384, 388, 407, 411, 415, 419, 438, 442 | The game on the card a shared save goes to: the one game with the same name (tags ignored). Shown with its reason and a Change button in "Do it for me"; the Change list has every game of that console. Typed by the person | No game with the name, or more than one: the app can't tell, so the list is open. In "Let me decide" the list is always open. Nothing is filled in yet **Always asked** (send): no suggestion in either way. |
| `Saves.tsx` | (top level) | 2 text, 1 select / 1 checkbox, 1 text, 1 select | 67, 230, 319 / 83, 248, 435 | Typed by the person Typed by the person. The copy to keep (the card's or the one kept here) is a choice of buttons: filled in only when the dates can be trusted, else both are shown and asked. See the save rules below. | Nothing is filled in yet The dates can't be trusted (the handheld's clock), so both copies are shown and the person picks. **Always asked** (replace): no suggestion in either way. |
| `StartUpRestore.tsx` | (top level) | 1 checkbox | 167 | Typed by the person | Nothing is filled in yet |
| `ThemeChoice.tsx` | (top level) | 1 radio | 59 | Typed by the person | Nothing is filled in yet |
| `Settings.tsx` | (top level) | 1 radio group (the language) | in the Language part | Typed by the person: the language is chosen by the person. The computer's language is only offered as a choice ("Use …"), never switched to | Nothing is filled in. The language is never changed by itself |
| `help-level/FilledIn.tsx` | help-level | 1 text | 17 | Typed by the person | Nothing is filled in yet |
| `help-level/HelpLevelControl.tsx` | help-level | 1 radio | 18 | Typed by the person | Nothing is filled in yet |
| `handheld/ConsoleMenu.tsx` | handheld | 2 checkbox, 1 radio | 158, 175, 199 | Typed by the person | Nothing is filled in yet |
| `handheld/HandheldTab.tsx` | handheld | 4 checkbox, 7 text, 5 radio | 96, 102, 173, 186, 220, 238, 289, 298, 322, 374, 391, 408, 413, 432, 441, 528 | Time zone: this computer's zone, in both ways, when the card has no zone and the person has not chosen. Startup volume: the card's own value, shown only, never filled in. Clock: on by default in both ways, with the reason and Change, written only with Save; a card set to off stays off. | Clock and volume are never filled in here, and the zone is filled in only as described |
| `handheld/ProjectFacts.tsx` | handheld | none (reads only; nothing is typed) | — | Nothing is filled in. The text shown is the file the handheld wrote, as it is | Nothing to fill in: the person copies it, and nothing is sent |
| `handheld/ConsoleCores.tsx` | handheld | 1 checkbox, 2 selects | — | Emulator and core: the ones the handheld itself reported as set now, in both ways. Without a report nothing is shown | Which consoles change is always ticked by the person |
| `handheld/ButtonLayouts.tsx` | handheld | 1 picture of the buttons, 2 radio buttons, 2 text fields, 1 select | — | The layout in effect: the game's own, the console's, or the normal one. Nothing is pre-filled except the console's name from the list | Which button does which job is always chosen by the person; "Back to normal" is always asked |
| `handheld/Borders.tsx` | handheld | 1 select, 1 file picker, 1 set button, 1 off link | — | The console's border: whether one is set. Nothing is pre-filled | The picture is always chosen by the person; "Off" is always asked |
| `handheld/PlayTab.tsx` | handheld | 1 select | 197 | Typed by the person | Nothing is filled in yet |
| `handheld/ProblemsList.tsx` | handheld | 1 text, 1 checkbox | 188, 213 | Typed by the person | Nothing is filled in yet |
| `handheld/RecipePanel.tsx` | handheld | 2 text, 3 select, 1 radio | 137, 154, 209, 221, 231, 242 | Typed by the person | Nothing is filled in yet |
| `handheld/SpeedPresets.tsx` | handheld | 1 checkbox | 44 | Nothing is filled in. No preset is suggested: the app has no measurement that shows one suits this card. | Never: the person picks a preset |
| `move/StepHandheld.tsx` | move | 1 text | 89 | Typed by the person | Nothing is filled in yet |
| `move/StepStartGames.tsx` | move | 1 checkbox | 74 | Typed by the person | Nothing is filled in yet |
| `move/StepSystem.tsx` | move | 1 text, 1 checkbox | 219, 273 | Typed by the person. The system choice (step 2, buttons, no typed field): the card's board, in "Do it for me" only, when exactly one system lists it as tested | Asked when the board is unknown, when two systems or only untested ones list it, and in "Let me decide" |
| `move/StepWrite.tsx` | move | 3 checkbox, 2 text | 204, 218, 290, 294, 299 | Typed by the person | Nothing is filled in yet **Always asked** (replace): no suggestion in either way. |
| `my-cards/MyCards.tsx` | my-cards | 1 search, 1 text | 238, 416 | Typed by the person | Nothing is filled in yet |
| `tools/play-together/tool.tsx` | tools | 2 select | 2 | Nothing is filled in. Both the second card and the game start empty, and the person chooses each one | Never filled in: both are chosen by the person |
| `tools/index.tsx` | tools | 1 text | 120 | Typed by the person | Nothing is filled in yet |
| `tools/game-picker/tool.tsx` | tools | 1 search, 3 text, 1 number, 2 checkbox | 132, 306, 352, 431, 435, 441, 447 | Typed by the person | Nothing is filled in yet |
| `tools/check-up/tool.tsx` | tools | 1 text | 194 | Typed by the person | Nothing is filled in yet |
| `tools/portmaster-install/tool.tsx` | tools | 1 text | 178 / 139 | Nothing typed here is filled in. The "PortMaster on this card" panel reads the card only (found or not, version, next step, from this card). The official installer in Downloads is offered by name and size; nothing is installed without a yes after the preview. Typed by the person | Checksums and the choice of zips: always the person's own Nothing is filled in yet **Always asked** (add-software): no suggestion in either way. |
| `tools/check-up/CompleteGames.tsx` | tools | 1 checkbox per incomplete game | list of incomplete games | Both ways: the incomplete games are ticked (the check's own result); programs to install again are never ticked | Nothing: the person unticks what they don't want |
| `tools/numeric-prefixes/tool.tsx` | tools | 2 radio, 1 checkbox | 120, 124, 183 | Typed by the person | Nothing is filled in yet |
| `tools/wifi-file/tool.tsx` | tools | 1 text (network name), 1 text (password, always typed), 1 checkbox / 2 text | 292, 325, 341 / 143, 161 | Network name: this computer's current Wi-Fi name, in both ways, once per card, while the person has typed nothing. Password: always typed Typed by the person | Network name: when this computer can't tell it (hidden, not on Wi-Fi, unreadable). Password: always Nothing is filled in yet **Always asked** (password): no suggestion in either way. |
| `tools/disc-playlists/tool.tsx` | tools | 4 radio per game, 1 checkbox, 1 button per action / 2 checkbox | per game / 138, 161 | Filled in: the choice per game starts as join-and-shrink for a joinable set, shrink for a single disc (reason shown in the line above the choice) Typed by the person | Asked: the choice can be changed, and the hide-entries checkbox is typed by the person Nothing is filled in yet |
| `tools/first-start/tool.tsx` | tools | 1 checkbox, 1 text | 39, 146 | Typed by the person | Nothing is filled in yet |
| `tools/unpack-games/tool.tsx` | tools | 1 text | 195 | Typed by the person | Nothing is filled in yet |
| `tools/find-missing-pictures/tool.tsx` | tools | 1 radio, 1 checkbox | 177, 323 | The picture for a game, by its file name, from the Libretro list (already in the tool, not new): the exact name is ticked; another region or version is offered, off until ticked. Shown with its reason. Nothing is sent until the Find button is pressed | Several pictures fit (asked, not picked), or the name matches none. Picking the kind of picture (box art, title, in-game) |
| `tools/hardware-compare/tool.tsx` | tools | 1 text, 1 checkbox | 211, 587 | Typed by the person | Nothing is filled in yet |
| `tools/save-convert/tool.tsx` | tools | 2 radio per save | 126, 138 | The copy's name, from the save's ending and data/save-pairs.json (`formatFor`), shown with its reason in "Do it for me". "Let me decide" shows the choices with the suggested copy checked, and its reason. | No listed format for the console or ending, or the file's size is not a listed size: nothing is offered and the reason is shown. |
| `tools/game-importer/tool.tsx` | tools | 1 select per file type, 1 Change button | 161, 175 | The console for a file type: the only console that uses that type (a file in a sheet's set takes the sheet's console). Shown with the reason and a Change button in "Do it for me". | A file type several consoles use (such as .zip): the app can't tell, so the person picks it. |
| `tools/rest-games/tool.tsx` | tools | 2 checkbox lists (one per part) | Nothing is filled in | Nothing is filled in: every game is ticked by the person. Suggestions (games not played for a year) are shown as a button that ticks them, from play dates the app trusts, and each stays a choice | Always the person's choice; the folder on the computer is chosen in a dialog |
| `tools/verify-games/tool.tsx` | tools | 1 select, 2 radio | 255, 305, 309 | Typed by the person | Nothing is filled in yet |
| `tools/black-screen/tool.tsx` | tools | 1 radio | 53 | Typed by the person | Nothing is filled in yet |
| `tools/hotkey-card/tool.tsx` | tools | 2 radio | 124, 141 | Typed by the person | Nothing is filled in yet |
| `tools/wifi-adapters/tool.tsx` | tools | 1 text | 103 | Typed by the person | Nothing is filled in yet |
| `tools/personal-photos/tool.tsx` | tools | 2 radio, 1 checkbox | 154, 157, 227 | Typed by the person | Nothing is filled in yet. The fit could follow the picture's shape; not built |
| `tools/help-bundle/tool.tsx` | tools | 1 checkbox | 121 | Typed by the person | Nothing is filled in yet |
| `tools/screenshots/UseAsPicture.tsx` | tools | 1 search, 1 select, 2 radio | 204, 208, 220, 223 | The game a screenshot was taken of: the one game in the same console with that name (the guess), shown with its reason in both ways, and a Change button in "Do it for me". Only when the guess is also the one clear match by title | No game is the one clear match: the person picks. Whole picture or crop is the person's choice (no default is filled in) |
| `tools/screenshots/tool.tsx` | tools | 1 text | 224 | Typed by the person | Nothing is filled in yet. Where to look first: the card's screenshot folder, which the scan already reads |
| `tools/shrink-pictures/tool.tsx` | tools | 2 radio | 130 | Largest side, Do it for me: the handheld's screen, read from this card's files in use (Picture size in the start-up file). When that is 320 or 480 it is picked; otherwise 480 is kept, with the reason. Without a readable size: 480, marked as the usual size. A size the person picks is never replaced | Largest side, Let me decide: both sizes shown with the same pick and its reason. The screen size is not known, so the usual size is only suggested |
| `tools/card-health/tool.tsx` | tools | 1 text | 183 | Typed by the person | Nothing is filled in yet |
| `tools/card-errors/tool.tsx` | tools | 1 text | 168 | Typed by the person | Nothing is filled in yet |
| `tools/edit-details/tool.tsx` | tools | 4 select, 1 search, 2 text, 1 checkbox | 270, 291, 328, 393, 405, 412, 525, 535 | Typed by the person | Nothing is filled in yet |
| `tools/menu-music/tool.tsx` | tools | 1 text | 202 | Typed by the person | Nothing is filled in yet |
| `tools/unused-media/tool.tsx` | tools | 1 text | 149 | Typed by the person | Nothing is filled in yet (moving unused pictures is always asked) Nothing is filled in yet **Always asked** (delete): no suggestion in either way. |
| `tools/start-picture/tool.tsx` | tools | 2 radio, 1 select | 203, 206, 210 | Typed by the person | Nothing is filled in yet. The turn and fit could come from the picture's shape; not built |
| `tools/favorites/tool.tsx` | tools | 2 checkbox | 152, 169 | Typed by the person | Nothing is filled in yet |
| `tools/battery/tool.tsx` | tools | 2 text | 53, 63 | Typed by the person | Nothing is filled in yet |
| `tools/game-guide/AddResult.tsx` | tools | 6 text, 2 select, 3 textarea, 1 date | 79, 83, 94, 105, 109, 113, 117, 121, 125, 129, 133, 156 | Typed by the person | Nothing is filled in yet |
| `tools/game-guide/tool.tsx` | tools | 1 text | 91 | Typed by the person | Nothing is filled in yet |
| `tools/why-no-save/tool.tsx` | tools | 3 text, 2 radio, 1 checkbox, 1 select | 277, 292, 296, 301, 312, 323, 338 | Typed by the person | Nothing is filled in yet |
| `tools/tags/tool.tsx` | tools | 9 select, 3 text, 1 search, 1 checkbox | 211, 223, 239, 254, 537, 547, 617, 661, 711, 715, 744, 776, 797, 880 | Typed by the person | Nothing is filled in yet |
| `tools/collections/tool.tsx` | tools | 1 text, 2 radio, 1 select, 1 search | 255, 272, 275, 283, 299 | Typed by the person | Nothing is filled in yet |
| `tools/patches/tool.tsx` | tools | 2 text | 158, 227 | Typed by the person | Nothing is filled in yet |
| `LibraryPage.tsx` | (top level) | 1 text | — | Typed by the person | Nothing is filled in yet |
| `IndieGames.tsx` | (top level) | 1 choice (It works / There is a problem) | — | The handheld's name is not known to the app, so it says "not known to the app". The system is the app's version and this computer's system | Nothing is sent by the app. The tester words are shown before the form opens, and the person submits the form on GitHub |
| `format/FormatCardScreen.tsx` | format | 4 checkbox or text, 1 text (name of the games card) | 165, 195, 254, 259 | The games card's name, ROMS2 for a second card, from the system's own warnings (`cardPlanFor`), with the reason and a Change button. Backup and the erase confirmation are never filled in | Erasing a card is always typed by the person; the name is asked when the system's warnings don't say **Always asked** (erase): no suggestion in either way. |
| `games/CollectionFromFilter.tsx` | games | 1 text | — | Typed by the person | Nothing is filled in yet |
| `games/FilterPanel.tsx` | games | 20 text, numeric | — | Typed by the person | Nothing is filled in yet |
| `games/SavedFilters.tsx` | games | 2 text | — | Typed by the person | Nothing is filled in yet |
| `help/HelpTab.tsx` | help | 1 text | — | Typed by the person | Nothing is filled in yet |
| `move/StepBackup.tsx` | move | 1 radio per backup, 1 checkbox | 91, 124 | The backup to use: the one the preview picks. The sure checkbox is typed by the person | Erasing and the confirmation are always asked |
| `move/StepCopy.tsx` | move | 1 checkbox per item | 134 | Every item to copy is ticked to start; the person unticks what they don't want | Nothing is filled in yet beyond the ticks shown |
| `new-cards/NewCardsPage.tsx` | new-cards | 1 text | — | Typed by the person | Nothing is filled in yet **Always asked** (erase): no suggestion in either way. |
| `new-cards/PairPage.tsx` | new-cards | 2 texts (ERASE, one per card) | — | Typed by the person | Nothing is filled in yet **Always asked** (erase): no suggestion in either way, for either card. |
| `tools/fill-from-folder/tool.tsx` | tools | 2 text, 1 input per run | — | Typed by the person: the folder to read. The plan (which console each file goes to) is shown with its reason, and nothing moves before one Yes | Nothing is filled in by a choice here; the plan is the app's own, shown for the person to accept |
| `tools/known-problems/tool.tsx` | tools | 1 text | — | Typed by the person | Nothing is filled in yet |
| `tools/ports/tool.tsx` | tools | 1 text | — | Typed by the person | Nothing is filled in yet |
| `tools/retroachievements/tool.tsx` | tools | 1 text (name), 1 password | — | Nothing is filled in: the app has no source for the name | **Always asked** (password): it is typed each time, and the page says first that it lies readable on the card until the handheld has started once |
| `tools/handheld-wifi-saves/tool.tsx` | tools | 1 text (address, optional) | — | The address the handheld reported on the card (read only) is filled in. The person can type another. Nothing is saved from it until Look at the saves finds the paired handheld | Never a guess: with no reported address the box stays empty and the person types it |
| `tools/handheld-wifi-saves/games-part.tsx` | tools | 1 text (address, optional), 1 radio group (games folder), 1 select per file type (console) | The games folder is picked when the handheld has only one games folder (the other is not there). Nothing else is filled in | The person presses Send. The console for a file type is never guessed when more than one console uses it: the box says "Choose a console" until the person picks one |
| `tools/handheld-wifi-saves/compare-part.tsx` | tools | 1 text (address, optional), 1 checkbox (save states), 1 radio pair per save changed on both sides | The address the handheld reported on the card, as for Copy saves. Save states are unticked. No radio is picked | The person presses Compare the saves, then Yes. A save changed on both sides is left alone until the person picks one for it |
| `tools/ssh-switch/tool.tsx` | tools | 1 checkbox, 1 text (address) | — | Nothing is filled in. The address is typed; the switch is never on by default and is confirmed with a tick | Always typed or ticked by the person: turning it on opens the handheld to the network |
| `tools/theme-video/tool.tsx` | tools | 1 text | — | Typed by the person | Nothing is filled in yet |
| `tools/community-tools/tool.tsx` | tools | 1 checkbox ("I know this card runs one of these systems.") | shown only after **Check the download**, when the system warning is given | Nothing is filled in. The app can't read ArkOS or dArkOS from a card yet, so it never ticks it | Never filled in: the person must tick it; without the tick, **Yes, copy it to the card** is refused |

## The handheld app's questions

The handheld app (`handheld/app.sh`) asks on the handheld's own small screen with the buttons. Its answer is the same
two words as on the computer. The computer's answer is written into `rk3326-studio/settings.conf` as `help=auto` or
`help=technical` when the app is installed and each time settings are saved; the handheld's own answer, given when the
computer had none, is kept in `rk3326-studio/help-level.txt`. Nothing is written before the answer. A settings file that
is a link, too big, or has a `help=` line that is not one of the two words (or two of them) counts as not answered, and
the handheld's own answer is not used then.

| Question | Filled in from | Asked because | Always asked? |
|---|---|---|---|
| How much should the app do for you? (Do it for me / Let me decide) | Nothing: the answer is never guessed | No answer on the computer or on the handheld, or the file is damaged | Asked once. B or "Not now" changes nothing; the question comes back next time |
| Install RetroMaxxed now? | Nothing | The app is not installed yet | Yes: adding our software. **Always asked**: No is marked first in both ways, no suggested Yes |
| Update the start-up parts now? | Nothing | A newer app is on the card | Yes: changes files. No is marked first |
| Remove RetroMaxxed? | Nothing | The person chose Remove, or the computer asked for it | Yes: removes files. No is marked first |
| Bring back this copy of a game (Find a game and Save copies) | Nothing: the copy is picked by the person | The person picked a copy | Yes: changes a save. **Always asked**: No is marked first in both ways; the save there now is kept as a copy first |
| Clean up Last Played, set a theme or a console list | Nothing new here: each screen's own question | The person chose the screen | Yes: changes files. Unchanged by this issue |

"Do it for me" shows one screen at first start (the question and Install, with Yes marked first). "Let me decide" shows
the explanation first, then the question. "Do it for me" lists Find a game, Bring back a save, Test this handheld and Status first in the main menu. Status shows the way chosen and where it came from, and offers a change only for an answer made on the handheld. Both ways run the same checks, the same copies and the same undo records, and
install the same files (`test/handheld-script.test.ts`, "how much the app does for you").
## Step 2: the system (first fill-in)

- **From:** the card's board (`oldCard.board`, read from the card's active device-tree file). Only for an ArkOS card that isn't the practice card: the practice card never has a board, so it always asks.
- **When:** "Do it for me", the board is known, and exactly one maintained system lists that board as tested (untested listings do not count against it). Otherwise nothing is filled in and the list is shown as it is today.
- **Shown:** "Chosen for you from this card", with "From this card: its board is …" and the system's own one-line reason. The other systems are under "Other systems" (folded).
- **Changed:** when the card's board changes, the filled-in choice is cleared. A choice the person made is never cleared or replaced by the app.
- **Where it's decided:** `move:fill-system` in `src/main/move.ts`. The window sends only the card's id.

## The start page (Cards page): the three ways in

The first choice, in `SetUp.tsx`, is three plain entries, each one sentence and one button, none needing a card in the reader: **New cards for my handheld** (Set up my new cards, with **Try it with practice cards first** beside it, and the saved steps offered first when they were started), **Only a new card for games** (Make a games card), and **Put another system on a card** (the older way: backup place, its steps and the card pick, shown only after that entry is opened).

- **Saved steps:** `newcards:status` (read only) says whether the steps were started and are not at their beginning. "Go on with my new cards" opens them; "Start over" asks once, and sends `start-over`, which keeps the copy of the old card and touches no card.
- **System card's page:** "Make new cards from this one" opens the steps with that card set as the old card in step 1 (`presetCardId`, sent once as a card check).
- **Backup place and room (step 1):** `newcards:view` gives the room (`room`: needed and free bytes) once the old card is judged; the page names the place (`backup-place:status`, name only, never a path) and offers "Choose another place" (`backup-place:choose`), then `recheck-room`. Not enough room stops before the copy, with how much is missing.
- **Older way's room:** the card's full size against the free space, shown with `backup-room`. The pick is blocked when short.
- **Practice:** the sample card reports a labelled practice board (`PRACTICE_BOARD` in `system-fill.ts`), used only for the practice card.
## Saves and emulator per game (core rules)

The rules for the save pages and the per-game emulator are in pure modules. They are tested. The per-game emulator suggestion is used by the panel; the save pages are not yet called by a screen, so the field table above still reads "Typed by the person" for them.
The rules for the save pages and the per-game emulator are in two pure modules, and they are tested. Which screen uses which rule is in the table below: **Shared saves** (`SaveShare.tsx`) uses the game rule, and **Putting saves back** (`BackupRestore.tsx`) uses the newer-copy rule and the partition reasons. The format rule, the copy-name rule, the typed-choice rule and the per-game emulator are **not used by any screen yet**.

| Field on the page | Filled in from | Asked when | Reason said | Code |
|---|---|---|---|---|
| Which game a save belongs to | Exactly one game in the folder with the same name (tags ignored). **Used by Shared saves.** | No game matches, or the same game is under two names (see `src/core/same-title.ts`). When several share the name, the file's size and then its checksum still decide. | "Only one game in this folder has the name …" | `matchSaveToGame` in `src/core/save-fill.ts`; the size and checksum step in `pickCardGame` in `src/core/save-share.ts` |
| Format of a save (ending) | `data/save-pairs.json` for that console folder and ending | The console or ending is not listed: shown as unknown | "Saves for gba use .sav or .srm (…)" | `formatFor` in `src/core/save-fill.ts` |
| Which copy is newer | Both dates from this computer, or handheld dates later than the card's clock proof. **Used by Putting saves back**, which shows both dates and the clock warning. | A handheld date with no clock proof, or earlier than it (the clock may be wrong, e.g. 2019 and 2021 saves written in 2025), a date in the future or before 2000, or saves under a minute apart. Both dates are shown: "The handheld's clock may be wrong." | "The dates on the card say … is newer." | `newerCopy` in `src/core/save-fill.ts`; the words on the page are in `src/core/backup-restore.ts` and `BackupRestore.tsx` |
The rules for the save pages and the per-game emulator are in two pure modules, and they are tested. Two screens use them now:

- **Use this save in another emulator** (`tools/save-convert/tool.tsx`): the format comes from `convertRows` in `src/core/save-convert.ts`, which calls `formatFor`. The window shows the copy's name with its reason, and a **Change** button. Preview is only offered once a choice is made. The copy is still checked again on apply by `planConvert` / `applyConvert`.
- **Saves tab** (`src/renderer/src/Saves.tsx`, `NewerCopy`): calls `newerCopy` on the card's copy (the handheld's date) and the newest good copy kept here (this computer's date). The card's date is never called newer by itself, so the usual result is "ask": both copies are shown with their dates and the handheld's-clock warning. The person's choice is kept in the list until the card changes; **Put back** still goes through the normal preview, which re-checks the card.

`matchSaveToGame` and the emulator rule are not on a screen yet.

| Field on the page | Filled in from | Asked when | Reason said | Code |
|---|---|---|---|---|
| Which game a save belongs to | Exactly one game in the folder with the same name (tags ignored) | No game matches, or the same game is under two names (see `src/core/same-title.ts`) | "Only one game in this folder has the name …" | `matchSaveToGame` in `src/core/save-fill.ts` |
| Format of a save (ending) | `data/save-pairs.json` for that console folder and ending | The console or ending is not listed: shown as unknown | "Saves for gba use .sav or .srm (…)" | `formatFor` in `src/core/save-fill.ts`, used by `convertRows` |
| Which copy is newer | Both dates from this computer, or handheld dates later than the card's clock proof | A handheld date with no clock proof, or earlier than it (the clock may be wrong, e.g. 2019 and 2021 saves written in 2025), a date in the future or before 2000, or saves under a minute apart. Both dates are shown: "The handheld's clock may be wrong." | "The dates on the card say … is newer." | `newerCopy` in `src/core/save-fill.ts`, used by `NewerCopy` in `src/renderer/src/Saves.tsx` |
| Name for a copy | Refused if any file already has the name | Always: the old save is kept and nothing is replaced | "A file is already at this name…" | `saveTargetFree` in `src/core/save-fill.ts` |
| Typed choice | Never overwritten while the card and the game stay the same. A new game or card clears it. | — | — | `shownValue` in `src/core/save-fill.ts` |
| Emulator per game | A disc that fails `src/core/ps1-disc.ts` is reported first, with no other emulator suggested. Otherwise the game's own choice is kept, or the console's first choice in `data/emulators.json` is filled in. | A console with no list is left as it is | "The usual choice for psx in data/emulators.json is …" | `emulatorFill` in `src/core/game-fill.ts` |

| Game fixes for this exact file | Name, size and SHA-256 of the game file all match an entry in `data/patches.json`. Titles and words never match a file. | No entry matches, or the file was not read (nothing is offered then) | "Known fixes for this file" in the panel | `matchFixesForFile` in `src/core/patches-match.ts` |
| Emulator suggestion in the "It starts, but breaks later" panel | Same rule as above: the disc check first (`discGate` in `src/core/fix-card.ts`), then the console's first choice. Every try is checked again on apply. | Shown with "Change" to pick any emulator the app lists | Words from `emulatorFill` | `suggestEmulator` in `src/core/fix-card.ts` |

Known-fix entries marked "idea", and any change the panel can't show, are for reading only. Nothing is applied from them.

**Known limit:** a card with one games partition has no partition choice to change, so the partition Change is hidden there. It is tested with two partitions in `test/backup-restore.test.ts`, not on a real card.

## If this breaks, look at

- A card opens with no answer: `installHelpGate` in `src/main/index.ts`, and the list in `OPEN_BEFORE_ANSWER`.
- The question shows again after answering: `help-level.json` in the app's data folder, and `readHelpLevelFile`.
- Step 2 fills in a system the card doesn't suit: `decideSystemFill` in `src/core/system-fill.ts`, then the `move:fill-system` handler.
- The start on the Cards page: `src/renderer/src/setup/SetUp.tsx`, then the rules above.
- Polling opens a card on its own before the answer: `src/renderer/src/App.tsx`, the `answered` check in the poll.

## Safe files (#362): the two ways

- **Do it for me:** "Check this card" checks all three kinds (programs, then archives, then games) after one press. The per-file list and the technical details are folded under a plain title.
- **Let me decide:** the same check, with a tick box for each kind (programs, archives, games), the list open, and each file's SHA-256 shown.
- **Both ways:** the yes before any checksum is sent, the key typed by the person, the warned-file rule and the limit are the same. Only what is asked and shown changes.
- The handheld asks again after answering: `read_help_answer` and `save_help_answer` in `handheld/app.sh`, and `help-level.txt` on the card.
- The computer's answer is missing on the card after install: `installHelper` and `saveSettings` in `src/core/handheld.ts` (the `help=` line).

## Always asked

Erasing, deleting, replacing, adding our software, sending anything and passwords are never answered in advance, in either way. A row marked **Always asked** has no suggestion: no fill function covers these actions. `test/always-asked.test.ts` checks that every such page is marked.

## Games: duplicates, emulator, game fixes, save formats

| Item | Suggestion and reason | Both ways? | Where it is tested | Why not (if not) |
|---|---|---|---|---|
| Duplicates (Games.tsx) | The copy to keep, with the rule that tells the copies apart, in one line | Yes: the reason line has no level check | `test/duplicates.test.ts` | — |
| Emulator per game (handheld/RecipePanel.tsx) | The console's usual emulator, from `emulatorFill` (src/core/game-fill.ts), with its reason; a broken disc or PSP game gets no emulator and says why | Yes: the suggestion shows in both; "Let me decide" also opens every choice | `test/game-fill.test.ts` | — |
| Game fixes (patches tool) | Not filled in. The fixes are matched by file and listed for the person to pick | No | — | A fix changes a game file. Picking one for the person would be a change they didn't ask for, so each one stays a choice (needs a real game to check the match). |
| Save formats (save-convert) | The copy's name from the save's ending, with its reason; see the save-convert row above | Yes | `test/save-convert.test.ts` | — |

## Connecting and PortMaster (#351)

| Item | Suggestion and reason | Why not (if not) |
|---|---|---|
| Wi-Fi copy address (tools/handheld-wifi-saves) | The address the handheld reported on the card, when it reported on. The box says so, and the person can type another. | Only used after the host key matches the one this computer was paired with. A different key stops with one sentence. |
| SSH address (tools/ssh-switch) | Not filled in. The address is typed. | The handheld reports its address only after it has joined Wi-Fi and answered on the card. Before that there is no safe source on the card or the computer, so the app asks. Filling it in from the answer is not built yet. |
| PortMaster version (tools/portmaster-install) | Shown as found or unknown per partition, read from the card only. Not filled in. | The version is read from the card's own files. Choosing the version to install would be a guess between the released zips, so the person picks. |
| PortMaster file (tools/portmaster-install) | The official installer found in Downloads is offered by name and size, with the reason it was found. Nothing is installed without a yes after the preview. | Checksums and the choice of zips stay the person's own. |
| Saved Wi-Fi password (#344) | Never filled in. | The owner's decision (#344). |

## Screen values (handheld)

Every text the handheld shows in a dialog: menu entries, questions, messages and titles, as the scripts write them. A variable part is shown as "…". Checked by `test/handheld-screen-values.test.ts`.

| File | Value |
|---|---|
| `handheld/screens/47-computer-internet.sh` | Use the computer's internet for this start? Nothing is saved. A restart leaves nothing. Not tried on a real handheld yet. |
| `handheld/screens/47-computer-internet.sh` | Which computer is it? B goes back. |
| `handheld/screens/47-computer-internet.sh` | Mac or Linux |
| `handheld/screens/47-computer-internet.sh` | Windows |
| `handheld/screens/47-computer-internet.sh` | Missing parts |
| `handheld/screens/47-computer-internet.sh` | Turn on the computer's sharing switch first. The guide says where it is. Then press OK, and keep the cable in. |
| `handheld/screens/47-computer-internet.sh` | Not connected. … |
| `handheld/screens/47-computer-internet.sh` | … B also stops it. Not tried on a real handheld yet. |
| `handheld/screens/47-computer-internet.sh` | Check again |
| `handheld/screens/47-computer-internet.sh` | Stop |
| `handheld/screens/48-let-computer-see.sh` | Let the computer see this screen for 10 minutes? It can then take pictures of it. Everything on the screen is visible to it, including typed text and Wi-Fi passwords. Nothing is recorded here. Stop, or a restart, takes it back. |
| `handheld/screens/48-let-computer-see.sh` | The computer could not be allowed to see the screen. Nothing was changed. |
| `handheld/screens/48-let-computer-see.sh` | The computer can see this screen until … and no later. Stop takes it back now. B also stops it. |
| `handheld/screens/48-let-computer-see.sh` | The computer can no longer see this screen. |
| `handheld/app.sh` | A newer RetroMaxxed is on the card (…). Update the start-up parts now? |
| `handheld/app.sh` | Updated. The new version takes effect at the next start. |
| `handheld/app.sh` | The update did not finish. … Try again from the menu. |
| `handheld/app.sh` | Remove RetroMaxxed? Every change it made is put back. Your pictures and play records stay. |
| `handheld/app.sh` | Adds start-up settings and one Tools entry. Nothing changes until you say yes. Install? |
| `handheld/app.sh` | Installed. Settings take effect at the next start. Change them in the desktop app. |
| `handheld/app.sh` | Nothing was installed. |
| `handheld/app.sh` | RetroMaxxed adds settings that apply at every start: start-up volume, background pictures, and recording of games that drop back to the menu. It also adds one entry to the Tools menu. Nothing changes until you say yes. |
| `handheld/app.sh` | Installed. Your settings take effect at the next start. Settings are changed in the desktop app. |
| `handheld/app.sh` | Nothing was installed. |
| `handheld/app.sh` | Choose an item. B goes back. More below: scroll down. |
| `handheld/app.sh` | Choose an item. B goes back. |
| `handheld/app.sh` | Nothing was changed. You will be asked again the next time you open RetroMaxxed. |
| `handheld/app.sh` | RetroMaxxed was asked to remove itself. Remove it now? |
| `handheld/screens/10-leaderboard.sh` | Leaderboard |
| `handheld/screens/20-badges.sh` | Badges |
| `handheld/screens/40-clean-up.sh` | Nothing to clear. No game has a play count or a last-played date yet. |
| `handheld/screens/40-clean-up.sh` | Last played |
| `handheld/screens/40-clean-up.sh` | Clear last played for … games? Only the last-played date and play count go. Games the app has timed keep their counts. |
| `handheld/screens/40-clean-up.sh` | Nothing was changed. |
| `handheld/screens/40-clean-up.sh` | The rk3326-studio folder is missing. Nothing was changed. |
| `handheld/screens/40-clean-up.sh` | It clears at the next start, before the game list loads. Restart the handheld now? |
| `handheld/screens/40-clean-up.sh` | Please restart the handheld yourself. |
| `handheld/screens/40-clean-up.sh` | The clear will happen at the next start. |
| `handheld/screens/45-save-copies.sh` | Install RetroMaxxed first. Then saves can be brought back from here. |
| `handheld/screens/45-save-copies.sh` | No save copies yet. They are made when a game ends, and at each start, once Save copies is on in the desktop app. |
| `handheld/screens/45-save-copies.sh` | No save copies yet. |
| `handheld/screens/45-save-copies.sh` | Choose a game. B goes back. |
| `handheld/screens/45-save-copies.sh` | Choose a copy. B goes back. |
| `handheld/screens/45-save-copies.sh` | Bring back this copy of …? The save there now is kept as a copy first. |
| `handheld/screens/45-save-copies.sh` | The save is back as it was in that copy. The save that was there is kept as a copy. |
| `handheld/screens/45-save-copies.sh` | The save was not brought back. Nothing was changed. |
| `handheld/screens/50-status.sh` | The way you chose is already selected here. |
| `handheld/screens/50-status.sh` | Change how much it does? Nothing changes until you choose. |
| `handheld/screens/50-status.sh` | Change how much it does? Nothing changes until you choose. |
| `handheld/screens/50-status.sh` | Saved. It takes effect at the next start. |
| `handheld/screens/60-find-game.sh` | This is the console you are looking at now. |
| `handheld/screens/60-find-game.sh` | Show only one console. All consoles shows every console. B goes back. |
| `handheld/screens/60-find-game.sh` | All consoles (…) |
| `handheld/screens/60-find-game.sh` | Every console is shown now, as you left it. |
| `handheld/screens/60-find-game.sh` | Show only one console. All consoles shows every console. B goes back. |
| `handheld/screens/60-find-game.sh` | All consoles (…) |
| `handheld/screens/60-find-game.sh` | Games with …. Showing: …. Press a console name to show only it. |
| `handheld/screens/60-find-game.sh` | Choose a console (now: …) |
| `handheld/screens/60-find-game.sh` | Change letters |
| `handheld/screens/60-find-game.sh` | No game starts with …. Pick another letter. |
| `handheld/screens/60-find-game.sh` | No game has the letters …. Remove the last letter to widen the search? |
| `handheld/screens/60-find-game.sh` | No game has been played yet. A game shows here after 20 seconds of play. |
| `handheld/screens/60-find-game.sh` | No favourites yet. Favourites are set in the games list of the handheld's menu. |
| `handheld/screens/60-find-game.sh` | Browse: pick a first letter. B goes back. |
| `handheld/screens/60-find-game.sh` | That is enough letters. Show results, or delete a letter. |
| `handheld/screens/60-find-game.sh` | Pick a first letter, or Played lately. B goes back. |
| `handheld/screens/60-find-game.sh` | The game list could not be made or saved on the card. Nothing was changed. |
| `handheld/screens/60-find-game.sh` | No games were found in the games folders. Check that the console folders are on the card. |
| `handheld/screens/60-tester.sh` | The test is finished. The result was saved to the rk3326-studio folder, as handheld-test.txt. |
| `handheld/screens/60-tester.sh` | The test is finished, but the result could not be saved. Nothing else was changed. |
| `handheld/screens/60-tester.sh` | This test needs evtest, which this system does not have. Nothing was changed. |
| `handheld/screens/60-tester.sh` | No button device was found on this system, so this test can't run here. Nothing was changed. |
| `handheld/screens/60-tester.sh` | The button device can't be read with the permission this app has, so this test can't run here. Nothing was changed. |
| `handheld/screens/65-find-duplicates.sh` | The change is made at the next start, before the game list loads. Restart the handheld now? |
| `handheld/screens/65-find-duplicates.sh` | Please restart the handheld yourself. |
| `handheld/screens/65-find-duplicates.sh` | The change will be made at the next start. |
| `handheld/screens/65-find-duplicates.sh` | Copies of the same game. Choose one to see its copies. B goes back. |
| `handheld/screens/65-find-duplicates.sh` | Which copy should stay? The others can be put away then. B goes back. |
| `handheld/screens/65-find-duplicates.sh` | Copies |
| `handheld/screens/65-find-duplicates.sh` | Nothing can be put away here. Every other copy has a save, or there are no other copies. |
| `handheld/screens/65-find-duplicates.sh` | What next? Copies are only hidden, never deleted. |
| `handheld/screens/65-find-duplicates.sh` | Put away the other copies (…) |
| `handheld/screens/65-find-duplicates.sh` | Nothing was changed. |
| `handheld/screens/65-find-duplicates.sh` | The change could not be asked for. Nothing was changed. |
| `handheld/screens/65-find-duplicates.sh` | No copies of games were found in any console. |
| `handheld/screens/65-find-duplicates.sh` | Choose a console. B goes back. |
| `handheld/screens/65-find-duplicates.sh` | The games could not be read. Nothing was changed. |
| `handheld/screens/65-find-duplicates.sh` | Note: … |
| `handheld/screens/65-find-duplicates.sh` | No game is put away. |
| `handheld/screens/65-find-duplicates.sh` | Put away. Choose one to bring it back at the next start. B goes back. |
| `handheld/screens/65-find-duplicates.sh` | Bring back all (…) |
| `handheld/screens/65-find-duplicates.sh` | Bring back all … games? They show in the menu at the next start. |
| `handheld/screens/65-find-duplicates.sh` | Bring back …? It shows in the menu at the next start. |
| `handheld/screens/65-find-duplicates.sh` | The change could not be asked for. Nothing was changed. |
| `handheld/screens/65-find-duplicates.sh` | Region first. The copy from this region is the one to keep. The computer's settings may have filled this in. |
| `handheld/screens/65-find-duplicates.sh` | Language first. A copy whose name says this language is the one to keep. The computer's settings may have filled this in. |
| `handheld/screens/65-find-duplicates.sh` | No preference |
| `handheld/screens/65-find-duplicates.sh` | Copies of the same game, found by name and tags as on the computer. Put away hides a copy in the menu at the next start. Nothing is deleted. B goes back. |
| `handheld/screens/65-find-duplicates.sh` | Find copies in all consoles |
| `handheld/screens/65-find-duplicates.sh` | Find copies in one console |
| `handheld/screens/65-find-duplicates.sh` | Region first: … |
| `handheld/screens/65-find-duplicates.sh` | Language first: … |
| `handheld/screens/65-find-duplicates.sh` | One per game in Find a game: $([ |
| `handheld/screens/65-find-duplicates.sh` | = 1 ] && echo on || echo off) |
| `handheld/screens/65-find-duplicates.sh` | Put away games (…) |
| `handheld/screens/65-find-duplicates.sh` | The games could not be read. Nothing was changed. |
| `handheld/screens/55-facts.sh` | Facts for the project |
| `handheld/screens/55-facts.sh` | The file is on the games card, in the rk3326-studio folder. Open the desktop app to copy it. Nothing was sent. |
| `handheld/screens/55-facts.sh` | The facts file couldn't be written to the card. Nothing was sent. Try again later. |
| `handheld/screens/56-sleep-test.sh` | Sleep and battery test |
| `handheld/screens/56-sleep-test.sh` | This handheld's clock can't be read, so the test can't be done here. Nothing was changed. |
| `handheld/screens/56-sleep-test.sh` | The card couldn't be written to, so the test was not started. |
| `handheld/screens/56-sleep-test.sh` | Started. Battery: … percent. (then five steps) |
| `handheld/screens/56-sleep-test.sh` | Was your game still there when it woke up? |
| `handheld/screens/56-sleep-test.sh` | Yes, it went on |
| `handheld/screens/56-sleep-test.sh` | No, it was gone |
| `handheld/screens/56-sleep-test.sh` | I had no game open |
| `handheld/screens/56-sleep-test.sh` | Does the save you made still load? |
| `handheld/screens/56-sleep-test.sh` | I haven't checked |
| `handheld/screens/56-sleep-test.sh` | Yes, it loads |
| `handheld/screens/56-sleep-test.sh` | No, it doesn't |
| `handheld/screens/56-sleep-test.sh` | A test is running. B goes back and leaves it running. |
| `handheld/screens/56-sleep-test.sh` | See the result |
| `handheld/screens/56-sleep-test.sh` | Start again |
| `handheld/screens/56-sleep-test.sh` | This measures what the battery loses while the handheld sleeps, and whether your game is still there. It writes down the charge now, and again when you come back. It changes no setting. Start? |
| `handheld/screens/56-sleep-test.sh` | The result couldn't be written to the card. The test is still open: try again later. |
| `handheld/screens/56-sleep-test.sh` | Saved on the card. Choose Facts for the project to add it to the text for the project. |

## Likely entry in lists (handheld)

When a list opens in "Let me decide" (and in "Do it for me"), the likely entry is already selected, with one reason line of 40 to 45 characters that fits 480x320. `ui_menu` in `handheld/app.sh` takes it from `MENU_DEFAULT` and `MENU_REASON`. The caller sets them only from a safe source:

- Change how much it does: the way already saved on this handheld (reason: "The way you chose is already selected here.").
- Find a game, Show only one console: the console shown now, or every console (the reason says so).
- No safe source: the first entry is selected and there is no reason line.

Questions marked **Always asked** never get a likely entry. Moving the selection is all the person needs to change it. Tested by `test/handheld-script.test.ts` ("the change-of-way menu…", "with no safe source…").
