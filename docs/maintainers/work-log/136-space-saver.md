# 136 Space Saver

## What it does
A new tool, **Space Saver**, in the Tools tab. It lists where space on the card could be saved, biggest first:
duplicate copies (Games tab), unused pictures (safe), unused videos (your choice), and Mac leftover files (safe).
Each line shows its size, how sure it is, and where to do it. Looking changes nothing.

## Files
- `src/core/space-saver.ts`: asks the existing checks for their files (`findDuplicates`, `findUnusedMedia`,
  `findMacLeftovers`, `readLibrary`, `checkDrive`), then combines them. `summariseSpaceSaver` is pure and has no disk access.
- `src/main/tools/space-saver.ts`: one action, `look`. Takes no arguments and sends no paths.
- `src/renderer/src/tools/space-saver/tool.tsx` and `tool.css`: the screen.
- `test/space-saver.test.ts`: tests on made-up numbers and on a temporary card.

## Decisions and why
- **Nothing new is built.** Each line is a call to a check that already exists. The screen says which tool does the work.
- **Each file counts once.** Lines can reach the same file. Safe lines claim shared files first, and the total is the
  sum of what each line claims, so overlaps are never added twice.
- **Unreadable is not zero.** If a source can't be read, or some of it was skipped, the line says so. A source with
  nothing found and nothing skipped shows "Nothing found". A source that was only partly checked shows "Not fully checked"
  when nothing was found in the part that was checked.
- **Saves and the copy to keep are never listed.** Duplicate copies with a save are left out.
- **Unpacking is not listed.** It takes more space, not less, and the original archive stays on the card.
- **Set-aside is not a saving on the card.** Every tool moves files into the card's archive folder, so the total says
  "could be freed once the archive folder is emptied". The notes say the same.
- **Two sureness labels:** "Safe" for pictures and Mac leftovers, "Your choice" for videos and duplicate copies
  (videos may be wanted).
- **The screen links by name, not by button.** Opening another tool needs a change to the shared Tools list, which
  the brief rules out. The line names the tool to open.

## Not done or not tested
- Not tested on a real handheld card or a Mac-written card.
- Duplicate copies that have pictures: removing a copy can leave its pictures unused. This is noted, not counted.
- The total is file sizes, not disk blocks.

## If this breaks, look at
- Totals too high or too low: `summariseSpaceSaver` in `src/core/space-saver.ts` (the `claimed` set).
- A line wrongly says "Nothing found": `gatherSpaceSaver` in the same file, and the `problem` text from each check.
- Wrong copies suggested: the filter on `copy.suggestedKeep` and `copy.game.hasSave` in `gatherSpaceSaver`.
- Layout: `src/renderer/src/tools/space-saver/tool.css`. Rows use `.rows li.saver-row` so the shared list style doesn't win.
