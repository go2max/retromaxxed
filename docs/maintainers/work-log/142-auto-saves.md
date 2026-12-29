# 142 Back up saves when a card goes in

## What it does
- On the Overview, when a card has saves, asks once: "Keep a copy of this card's saves on this computer each time you put it in?" Buttons: Yes, Not now, Don't ask for this card.
- After Yes, each time the card's report is opened, the app copies new and changed saves into the existing save vault on this computer. It only reads the card.
- The Saves tab has a line with the choice, the last run and how many were kept, with buttons to change it.
- After a run, one line says what happened: "Kept 4 new saves.", or nothing when nothing changed. Unreadable saves and missing saves are named with their counts. Missing saves get a "See the saves" button, which opens the Saves tab with the existing restore.

## Files
- src/core/save-keep-choice.ts: the per-card choice file (choice, last run time and count). Read, write with read-back, damaged file moved aside.
- src/core/keep-copy-words.ts: the short sentences. Each returns null when nothing should be said.
- src/main/saves.ts: IPC saves:keep-choice-get and saves:keep-choice-set. A finished run is recorded for a card that has a choice.
- src/preload/saves-api.ts: the two calls for the renderer.
- src/renderer/src/KeepSavesAsk.tsx: the Overview question, the result line, and the Saves tab line.
- src/renderer/src/Report.tsx, Saves.tsx: mount points. The old copy-on-open effect is removed (see decisions).
- test/save-keep-choice.test.ts: 16 tests on the choice file and the sentences.

## Decisions and why
- Reused keepSaves and the save vault as they are. No second store.
- The choice is kept in the app's data folder, keyed by the card's fingerprint only (sizes), like the clock question. Never on the card.
- "Not now" is not stored, so the question comes back on the next visit. This was a choice, not a requirement.
- Removed the old effect that copied every card's saves on open when the global switch was on (default on). It copied without asking, which the issue rules out. The global switch is still in the Saves tab and no longer copies by itself. Decide later whether to remove it.
- "Keep when it goes in" is done as "when the card's report is opened", because the app has no plug-in event here. Plug events differ by system (see the issue).

## Not done or not tested
- No screenshots in the real app (light 1080, dark 640). Not run here.
- Not built: "not enough space" stop message; full-computer test. Not checked on Windows.
- Not built: the 5,000-save test, the card-pulled-halfway test, the wrong-clock test, the same-card-two-slots test. Existing keepSaves tests in save-vault.test.ts were not changed and still pass.
- The issue's original Done-when list (registered-card jobs, trigger once per card, cancel, automation off) is not part of this change and is not met.

## PR text (no pull request was opened; the branch is pushed for review)
What: one question per card; copies on each open after Yes; one line with the result; missing saves named with a restore button.
Tested: vitest save-keep-choice (16), save-vault, save-prune, saves-review, save-share (96 total). tsc and build pass.
Not tested: real app screenshots, full-computer, 5,000 saves, plug-plus-pull mid-copy.
Done when (updated text): question once per card: met in code, not seen in app. Copies after Yes each time: met in code, tested only through the choice store. Missing saves never removed: relies on the existing keepSaves rules, not re-tested here. One quiet line: met in code. Restore button: met, opens the Saves tab.

## If this breaks, look at
- Overview question missing or repeating: src/renderer/src/KeepSavesAsk.tsx (hasSaves and the choice from keepChoiceGet).
- Copies not made after Yes: the effect in KeepSavesAsk.tsx, and saves:keep in src/main/saves.ts.
- Choices lost after restart: save-keep-choices.json in the app data folder; a damaged copy is renamed with .damaged- and not deleted.
