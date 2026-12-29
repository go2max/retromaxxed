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
| `BackupRestore.tsx` | (top level) | 1 select, 1 text | 121, 158 | Typed by the person | Nothing is filled in yet |
| `CardKind.tsx` | (top level) | 1 select | 73 | Typed by the person | Nothing is filled in yet |
| `Cheats.tsx` | (top level) | 4 text, 1 textarea, 1 checkbox | 120, 130, 150, 216, 277, 362 | Typed by the person | Nothing is filled in yet |
| `DeviceReport.tsx` | (top level) | 3 text, 1 textarea, 1 select | 127, 136, 140, 169, 178 | Typed by the person | Nothing is filled in yet |
| `Games.tsx` | (top level) | 4 text, 2 radio, 1 select | 161, 180, 184, 194, 204, 389, 549 | Typed by the person | Nothing is filled in yet |
| `History.tsx` | (top level) | 1 text | 147 | Typed by the person | Nothing is filled in yet |
| `ListParts.tsx` | (top level) | 1 checkbox | 66 | Typed by the person | Nothing is filled in yet |
| `Logs.tsx` | (top level) | 2 text, 1 radio, 1 checkbox | 220, 230, 283, 286 | Typed by the person | Nothing is filled in yet |
| `SaveShare.tsx` | (top level) | 1 checkbox, 6 text, 2 textarea | 366, 384, 388, 407, 411, 415, 419, 438, 442 | Typed by the person | Nothing is filled in yet |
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
| `tools/game-importer/tool.tsx` | tools | 1 select | 161 | Typed by the person | Nothing is filled in yet |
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
| Install RK3326 Studio now? | Nothing | The app is not installed yet | Yes: adding our software. Yes is marked first in "Do it for me"; No is marked first in "Let me decide" |
| Update the start-up parts now? | Nothing | A newer app is on the card | Yes: changes files. No is marked first |
| Remove RK3326 Studio? | Nothing | The person chose Remove, or the computer asked for it | Yes: removes files. No is marked first |
| Bring back this copy of a game (Find a game and Save copies) | Nothing: the copy is picked by the person | The person picked a copy | Yes: changes a save. Yes is marked first; the save there now is kept as a copy first |
| Clean up Last Played, set a theme or a console list | Nothing new here: each screen's own question | The person chose the screen | Yes: changes files. Unchanged by this issue |

"Do it for me" shows one screen at first start (the question and Install, with Yes marked first). "Let me decide" shows
the explanation first, then the question. "Do it for me" lists Find a game, Bring back a save, Test this handheld and Status first in the main menu. Status shows the way chosen and where it came from, and offers a change only for an answer made on the handheld. Both ways run the same checks, the same copies and the same undo records, and
install the same files (`test/handheld-script.test.ts`, "how much the app does for you").

## If this breaks, look at

- A card opens with no answer: `installHelpGate` in `src/main/index.ts`, and the list in `OPEN_BEFORE_ANSWER`.
- The question shows again after answering: `help-level.json` in the app's data folder, and `readHelpLevelFile`.
- Polling opens a card on its own before the answer: `src/renderer/src/App.tsx`, the `answered` check in the poll.
- The handheld asks again after answering: `read_help_answer` and `save_help_answer` in `handheld/app.sh`, and `help-level.txt` on the card.
- The computer's answer is missing on the card after install: `installHelper` and `saveSettings` in `src/core/handheld.ts` (the `help=` line).
