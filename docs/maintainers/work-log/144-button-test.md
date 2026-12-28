# 144 Buttons, screen and sound tester

**What it does.** A new screen in the handheld app's Tools entry, "Test this handheld". Three pages: buttons and
sticks shown live (each button ticked when pressed; a stick shows its position, and "moves while untouched" after
3 quiet seconds); full-screen red, green, blue, white, black; one short tone, answered heard or not heard. It writes
`rk3326-studio/handheld-test.txt` on the card when it ends.

**Files.** `handheld/screens/60-tester.sh`, `test/handheld-tester.test.ts` (new), `test/handheld.test.ts` (menu list),
`docs/handheld-helper.md`, this note and the index row.

**Decisions.**
- One app, one menu entry. Not a second Tools entry.
- Buttons come from `evtest` on the dArkOS joystick path, which needs `evtest` installed. Not from the dArkOS
  Controller Tester: it is not run from here and its output is not parsed.
- Stick ranges come from evtest's own Min and Max lines. No range means "no range", not a guess.
- Quit is Select and Start together (not one button), so one broken button can't trap anyone. A 30-second limit
  ends any page. Keyboard: Enter, y, n, r, Escape.
- Colours are full-screen console backgrounds (256-colour codes), not framebuffer writes.
- The tone uses `speaker-test` at the current volume. It was not made quieter: that would need `amixer` and a
  restore, and the control names vary by board. Say so when reading results.
- evtest runs under `timeout 1800`, and is killed on every way out we can trap. A SIGKILL cannot be trapped: the
  reader then stays until the next button event (its output pipe closes) or 30 minutes.
- Result file: temporary name, then renamed. Only our own file is replaced.

**Not done.**
- The desktop check-up (#143) does not show the result. That is a new step in `check-up.ts` and the check-up types,
  so it is not a small change; left for a follow-up.
- Not on a real handheld. Not on a real `/dev/input`, sound or screen. Fakes only.
- Stick calibration (#65) and clone audio (#74) are out of scope.
- A tester who holds a stick at the edge of the rest zone may see neither "moved" nor "untouched" for it.

**Tested.** `test/handheld-tester.test.ts` (10 tests) with fake evtest and speaker-test on a PATH of their own:
no evtest, no device, a full run (buttons, colours, tone heard, result), Select and Start, the time limit, sticks and
drift, a 64x24 and a 45x17 screen with nothing cut off, a TERM half way (reader stopped, console reset, no result),
and a check that only the result file is added. The time limit was broken once: the idle test then failed (exit
143 at the 30-second limit), and the change was reverted. `test/handheld.test.ts` lists the new menu entry.
Unreadable device with permission denied was not tested: the test runs as root, which reads anything.

**If this breaks, look at.** `tester_line` (evtest's line format, and its Min and Max lines), `tester_action` (what
each button does on each page), `tester_run` (the loop and the idle timer), and `tester_finish` (the result file).
