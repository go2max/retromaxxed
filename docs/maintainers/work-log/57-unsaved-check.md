# 57: Bulk metadata editor: check the rating and ask before leaving

## What it does
The Edit game details tool (issue #57) already edits genre, players, year, rating, favourite, hidden and tidy titles
for chosen games. This change makes sure:
- A rating outside 0 to 5, a negative, a comma decimal, text, or a fifth decimal is refused with a plain message,
  both on the screen and in the request checks. 0 and 5 are accepted.
- Leaving the tool with choices that would be dropped asks first. That covers Back to tools, Escape, switching tabs,
  and switching console.
- Leaving never asks when nothing is chosen, or when text was typed and then deleted.

## Files
- src/renderer/src/tools/edit-details/fields.ts: `hasFields` now ignores text that is blank; `LEAVE_TEXT` is the one question.
- src/renderer/src/tools/index.tsx: the Tools tab asks on Back and Escape. The tool reports `onUnsaved`.
- src/renderer/src/tools/edit-details/tool.tsx: reports unsaved choices; uses the shared question.
- src/renderer/src/Report.tsx: a tab switch from Tools asks first. The Tools tab's open tool is dropped when the tab
  changes (the panels unmount), so asking matters.
- test/edit-details-fields.test.ts: rating edges, core refusals, and the leave decision.

## Decisions and why
- "Nothing changed" means no choice made. A value equal to what the list already holds still counts as a choice,
  because the screen cannot know that without a preview. Keeps the check simple and never misses a real choice.
- The tab switch asks; the window close does not. Closing needs the main process to show a dialog, and that file is shared.

## Not done or not tested
- Closing the window with unsaved choices does not ask. Needs a main-process prompt (not built).
- Switching to another card is not covered by this change.
- Tabs opened by a tool's own button (studio:open-tab) skip the question.
- Not tested on a real handheld card. The sample card was used in the app.

## If this breaks, look at
- The question does not show: check `unsaved` in tool.tsx and `onUnsaved` in tools/index.tsx.
- Leaving asks with nothing chosen: check `hasFields` in fields.ts.
