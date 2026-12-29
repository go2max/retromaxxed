# 117: Linux, what is left: permission and a pulled card

**What it does.** On Linux, the write asks for administrator rights with pkexec (the system's password window). This
note covers the two tests the issue still needed: a refused password window changes nothing and says so, and a card
pulled while it is written is reported as failed, never finished.

**Files.** `test/helper-job.test.ts` (new: pkexec exit 126 and 127 are "declined" and the helper is not run).
Code is unchanged: `src/main/helper-job.ts` and `src/core/flash/index.ts` already treat 126 and 127 as declined.

**Decisions.**
- Exit 127 is taken as a refusal too. Most likely that is right (pkexec reports a failed or refused password the same
  way), but I could not check it on a real Linux computer. If pkexec ever reports a missing helper as 127, the screen
  would say "Permission was not given" for it. Check on #305.
- Existing tests already cover the rest, and were run again and pass: `test/flash-helper.test.ts` (a card that is
  removed before the write, and "the person says no": declined, card untouched, nothing left behind),
  `test/flash-write.test.ts` (removal after the first MB: card-removed, touched; with the check skipped, a removal
  during the write "stops and reports a failure, never done"), and `test/move-text.test.ts` (the words for declined: "Permission was not given. The card was not touched."
  and for card-removed: "The card was taken out during the write.").
- Nothing new in the window and nothing in `src/core/flash` was changed, so the macOS permission work does not clash.

**Not done or not tested.**
- A real Linux computer, a real card and a real password window: all on #305.
- The write itself on Linux with a pulled card is tested with fake devices, not a real reader.

**Done when (#117).**
- Refusing the permission window changes nothing and says so in plain words: met by `helper-job.test.ts` ("pkexec exit
  126 / 127 … declined") and `move-text.test.ts` ("not touched"). Not checked with a real window.
- A card that disappears while it is written is reported as failed, never as finished: met by the `flash-write.test.ts`
  removal tests above (no test was added for it here).

**If this breaks, look at** `declined()` in `src/core/flash/index.ts` and `declinedLaunch()` in `src/main/helper-job.ts`
(the codes 126 and 127), and `flashOutcomeText` in `src/renderer/src/move/text.ts` for the words.
