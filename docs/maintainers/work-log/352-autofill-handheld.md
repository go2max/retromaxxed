# 352 Fill in by itself: the handheld app

**What it does.** The computer's answer to "How much should the app do for you?" is written onto the card as a
`help=` line in `settings.conf`, when the app is installed and each time settings are saved. The handheld reads it. If
there is none (or it is damaged), the handheld asks once, with the buttons, before anything is touched. "Do it for me"
puts the suggested answer first and shows the first-start question on one screen. "Let me decide" shows the
explanation first, as before. Nothing else changes: the same checks, copies and undo records in both ways.

**Files.** `handheld/app.sh` (`read_help_answer`, `save_help_answer`, `ask_help_level`, `first_run`, `main_menu`,
`remove_all`); `src/core/handheld.ts` (`help` in `parseFull`, `formatSettings`, `installHelper`, `saveSettings`,
`requestRemoval`, `saveTheme`, and the console list save keep the line); `src/main/handheld.ts` (passes the computer's
answer to install and save); `docs/maintainers/filling-in.md` (the questions table). Tests:
`test/handheld-script.test.ts` ("how much the app does for you"), `test/handheld-help-carry.test.ts`. Existing tests
now give their fake installs a computer answer (`'technical'`), so they test what they did before.

**Decisions.**
- The computer's answer lives in `settings.conf` (the one file the computer already writes), so it travels with the
  install and with every save. The handheld's own answer lives in `help-level.txt`, used only when `settings.conf` has no
  `help=` line. A damaged settings file (a link, too big, a `help=` line that is not one of the two words, or two of
  them) is no answer, and the handheld's own answer is not used then. This is stricter than the desktop, on purpose.
- "Not now", B and Escape change nothing and leave the app; the question comes back next time. Installing still asks.
- Removal deletes `help-level.txt` and its temporary copy. The answer is saved by writing a copy and swapping it in.

**Not done.**
- The "usual jobs in at most three presses" line, and fewer screens for finding a game, bringing back a save, setting
  the clock and checking Wi-Fi. Find a game and the button tester belong to other open work (#167 and the tester), so
  those screens are not changed here. The clock is the desktop's (ClockMatch.tsx) and was not changed.
- The Status screen does not yet show the answer.
- No screenshots: `dialog` is not installed here. The question's text at 640x480 (60 columns) and at 480x320 (44
  columns) was checked by reading the text, not by looking at the screen.
- Real handheld: not tested here (#305).

**Tests.** A fake root: a computer answer is carried (no question; Yes first); a missing answer is asked once and "Not
now" leaves every file as it was; a damaged settings file, two help lines, an empty help line, a link, and a damaged
saved answer count as not answered; a cut-off write leaves no answer and is asked again; removal leaves no answer file;
both ways install the same file names; the start-up script runs with the answer on the card. Desktop: the line is read,
written, kept by every save, and added to older settings. Broken: the "two help lines" check, and the test failed.

**If this breaks, look at.** `read_help_answer` (which file counts as the answer), `ask_help_level` (the question),
`first_run` (the two layouts), and `parseFull` / `formatSettings` (the `help=` line in `src/core/handheld.ts`).
