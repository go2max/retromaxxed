# 144 Buttons, screen and sound tester

**What it does.** A new screen in the handheld app's Tools entry, "Test this handheld". Three pages: buttons and
sticks shown live (each button ticked when pressed; a stick shows its position, and "moves while untouched" after
3 quiet seconds); full-screen red, green, blue, white, black; one short tone, answered heard or not heard. It writes
`rk3326-studio/handheld-test.txt` on the card when it ends.

**Files.** `handheld/screens/60-tester.sh`, `test/handheld-tester.test.ts` (new), `test/handheld.test.ts` (menu list),
`docs/handheld-helper.md`, this note and the index row.

**Decisions.**
- One app, one menu entry.
- Buttons come from `evtest` on the dArkOS joystick path. Aliases are mapped (BTN_A is BTN_SOUTH, checked in
  input-event-codes.h). Any other name is shown as "Other button: NAME", counts as a press, and is written in the result.
- Quit is Select and Start together. A 30-second limit ends any page. Any button held for 2 seconds goes on.
- No keyboard input. gptokeyb turns B into Escape, so Escape would quit on every B press. Presses come from evtest only.
- After the tone, presses already queued are dropped; a later answer is read as normal.
- evtest is run as `stdbuf -oL` when stdbuf exists. Upstream evtest sets stdout unbuffered on pipes (evtest.c), so
  this matters only for older builds. The result file says which was used.
- Stick ranges come from evtest's Min and Max lines. No range means "no range".
- The tone plays at the current volume; it is not made quieter (that needs amixer).
- evtest runs under `timeout 1800`. A SIGKILL cannot be trapped: the reader then ends on the next button event or
  after 30 minutes.
- Colours are full-screen console backgrounds, not framebuffer writes.

**Not done.**
- The check-up (#143) does not show the result yet: a new step, not a small change.
- Not on a real handheld, real `/dev/input`, sound or screen. Fakes only.
- Button codes on the RK3326 joypad are not confirmed. The public SDL controller database uses joystick indices, and
  the kernel driver file was not reachable, so the names come from evtest at run time.

**Tested.** `test/handheld-tester.test.ts` (16 tests) with fake evtest and speaker-test on a PATH of their own.
Broken once each: unknown names dropped (the Other test failed); the post-tone drop off (the tone test failed).
Both reverted. Block-buffered fake evtest with and without a stdbuf shim. Unreadable device not tested (runs as root).

**If this breaks, look at.** `tester_label_of` and `tester_line` (names and evtest's format), `tester_hold_check`,
`tester_drain_queued` (post-tone), `tester_run`, and `tester_finish` (the result file).
- gptokeyb types every press into the console while the test runs. Those keys are hidden and thrown away before the result shows; otherwise they would close it and press things in the menu. Checked on a real terminal pair, not on a handheld.
