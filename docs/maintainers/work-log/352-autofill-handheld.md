# 352 Fill in by itself: the handheld app

**What it does.** The computer's answer to "How much should the app do for you?" is written onto the card as a
`help=` line in `settings.conf`, on install and on each save. The handheld reads it. With none (or a damaged one), it
asks once, with the buttons, before anything is touched. "Not now" or B changes nothing. "Do it for me" puts the
suggested answer first, shows the first start on one screen, and lists the usual jobs first in the main menu.
Status shows the way chosen and its source, and offers a change for an answer made on the handheld.

**Files.** `handheld/app.sh` (`read_help_answer`, `save_help_answer`, `ask_help_level`, `first_run`, `menu_order`,
`main_menu`, `remove_all`); `handheld/screens/50-status.sh` (`help_line`, `status_change_help`); `src/core/handheld.ts`
(`help=` in parse, format, install, save, theme, removal and console list); `src/main/handheld.ts`; the questions table
in `docs/maintainers/filling-in.md`. Tests: `test/handheld-script.test.ts` ("how much the app does for you"),
`test/handheld-help-carry.test.ts`. Other handheld tests give their fake installs a computer answer.

**Decisions.**
- The computer's answer is in `settings.conf` (the file it already writes), so it goes with install and save. The
  handheld's own answer is `help-level.txt`, used only when `settings.conf` has no `help=` line. A damaged settings file
  (link, too big, a bad or doubled `help=` line) is no answer, and the handheld's own answer is not used then.
- An answer made on the computer is changed there, not on the handheld: the handheld's change would not win.

**Usual jobs, presses from the app's start, Do it for me (main menu: the first item is highlighted, so A opens it).**
- Find a game: 1 to open (the first item). The first screen lists Played lately and the first letters that exist on
  this card with counts. Played lately: 2 to open, then 1 for each step down to the game (its place in the list
  grouped by console). Letter M: 2 (the second item). A game by its first letter: about 3 to open the letter, then
  the console headings and games; the word search stays as "Type letters to search" (last item). Target not met for
  "any of the ten in 3 presses": the most recent game is about 6 presses, because the list is grouped by console.
- Bring back a save: 2 to open (5); Yes is marked now (1 press, was 2). About 4 for the first game.
- Matching the clock: 0; no clock screen on the handheld (the desktop app sets it).
- Button test: 3 to open (8), then its own steps.
- Status: 4 to open (6). Let me decide keeps the old order (Find a game is 7 there). A long menu says "More below".

**Not done.** Played lately in 3 presses (see above); results grouped by console, not by recency. Real handheld and screens at 480x320 (#305). Status and
the first screens are real `dialog` captures at 60x20 and 44x16 in scratchpad/work/352/screens/captures, and the
question text fits both. At 44x16 the main menu scrolls, so Update and Remove are below the fold (existing layout).

**Tests.** Fake root: carried answers; asked once, "Not now" changes nothing; damaged, doubled, empty or linked settings
and a damaged saved answer count as not answered; a cut-off write; removal; both ways install the same names; Status;
menu order. Mutation: the "two help lines" rule was broken and a test failed.
**If this breaks, look at.** `read_help_answer` (which file counts), `ask_help_level` (the question), `menu_order`
(the order), `status_change_help` (the change), and `parseFull` / `formatSettings` (the `help=` line).
