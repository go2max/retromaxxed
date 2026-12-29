# 37 RetroAchievements login

**What it does.** The person types a RetroAchievements user name and password on the computer. The handheld app puts them into both RetroArch settings files at the next start, and turns achievements on. "Turn it off" puts the old lines back.

**Files.**
- `src/core/retroachievements.ts`: the checks, the request text, the preview (no password in it).
- `src/core/handheld.ts`: `saveRetroRequest` writes `retroachievements-request.txt` in the card's `rk3326-studio` folder.
- `src/main/tools/retroachievements.ts`: the window joins here. Records only the file name.
- `src/renderer/src/tools/retroachievements/tool.tsx` and `retro.css`: the page. It shows the warning before saving.
- `handheld/payload/boot.sh`: `retro_stage` (called after the SSH stage), `retro_read_request`, `retro_set_line`. The undo case removes the request file.
- Tests: `test/retroachievements.test.ts` (checks, tool), `test/handheld-retroachievements.test.ts` (the boot stage on a fake root).

**Decisions.**
- The request is a card file, like the SSH request. The handheld reads it at each start, then removes it in every run that reads it, so the password is on the card only until the first start.
- The old password is never kept. The journal lives on the Linux partition, which is the same card, so a copy there would be readable too. When there was an old password, the journal keeps an empty password line, and the handheld writes a note. "Off" puts the empty line back, so it is not the exact old line. This is the one place "old lines back exactly" does not hold, and the page says so.
- Each of the three lines is swapped in as its own whole-file copy, journalled first. A stop after any step leaves each file whole; the next start finishes.
- Nothing is added to a file that lacks one of the three lines. The note says so.
- While RetroArch runs, the request waits for the next start.
- Usernames: letters, digits, dot, dash, underscore, up to 40. Passwords: printable ASCII, no quote or backslash, up to 256. Quote and backslash are refused because they would break RetroArch's quoted line.
- Token not built: the issue prefers a token, but the brief asked for name and password.

**Not done, not tested.**
- Not tried on a real handheld or with a real RetroAchievements account. Whether RetroArch 32 and 64 both pick the lines up at the next start is untested; this is on #305.
- The password does sit in RetroArch's file in plain text after the first start, because RetroArch reads it there. The page says so.
- The menu may have its own RetroAchievements setting that overrides these files. Not checked.
- "Off" restores the old lines even if the person changed them since. The generic undo does this; it is not guarded like the emulator settings.
- No message at the start of a game (that is #305).

**If this breaks, look at.** `retro_stage` and `retro_read_request` in `handheld/payload/boot.sh`; the request shape must match `requestText` in `src/core/retroachievements.ts`. A "not in the form" note means the two disagree.

**Tests.** `npx vitest run test/retroachievements.test.ts test/handheld-retroachievements.test.ts`. The shell tests run on Linux only; they are skipped elsewhere.
