# 89: Keyboard focus on confirm steps, and errors that screen readers hear

## What it does
- When a confirm step opens (undo or remove in History, the fix question in the handheld problems list, the start of a card speed test), focus now lands on Cancel or Back. Before, it landed on the button that does the change, so holding or repeating Enter could start a delete or a write.
- Error messages on the main screens now have `role="alert"`, so a screen reader announces them. Before they were only red text.

## Files
- `src/renderer/src/History.tsx`: Cancel gets focus; Remove / Put back does not.
- `src/renderer/src/handheld/ProblemsList.tsx`: same for "Make this change".
- `src/renderer/src/tools/card-speed/tool.tsx`: Back gets focus; "Start the test" does not.
- `role="alert"` added to `callout problem` messages in App, Preview, Artwork, Games, Logs, Cheats, move/MoveFlow, move/StepWrite, move/ComputerCheck, tools/game-picker.
- `test/keyboard-access.test.ts`: two source-wide checks (see below).

## Decisions and why
- Focus moved to Cancel rather than removing focus entirely, so a keyboard user always lands on a visible, safe button.
- The source check only allows Cancel, Back, Close or "Not now" to take focus on open. It reads `.tsx` as text, so it is a guard, not a full audit.
- Enter in text fields: every `<form>` and Enter handler was read. None starts a delete or flash. Not turned into a test.

## Not done or not tested
- Errors in plain `warn-text` lines (about 70 places) still have no live role. Only the red "callout problem" messages were covered.
- Not walked with NVDA or VoiceOver. Not walked by keyboard in the running app.
- No behaviour test for focus: the check is on the source text.

## If this breaks, look at
- A confirm step that focuses its action button again: the test "only Cancel, Back or Close may take focus on open" names the file.
- A new error line with `callout problem` and no `role`: the second test names it.
