# 142 Back up saves when a card goes in

## What it does
- Copying is ON by default for each card that can be told apart. No question.
- After the card's report opens, new and changed saves are copied to the existing save vault on this computer. Only the card is read.
- The first time for a card, the Overview shows one calm line: "This app keeps a copy of this card's saves on this computer." Buttons: See the saves, Turn off for this card. It is shown once.
- The Saves tab shows whether copies are on, the last run and how many were kept, with a button to turn them off or on.
- After a run, one line says what happened. Nothing when nothing changed. Unreadable saves are named with a count. Missing saves get a "See the saves" button.
- Not enough room on the computer: the run stops before any write and says how much more is needed.
- Cards that can't be told apart (size unknown) get no copies, as before. Nothing is mixed.

## Files
- src/core/save-keep-choice.ts: per-card record (off, told, last run). Read, write with read-back, damaged file moved aside.
- src/core/keep-copy-words.ts: the short sentences. Each returns null when nothing should be said.
- src/core/save-vault.ts: keepSaves now checks room before writing (freeBytes can be injected for tests).
- src/main/saves.ts, src/preload/saves-api.ts: IPC for get, set off, and told.
- src/renderer/src/KeepSavesAsk.tsx: the Overview line, the result line, and the Saves tab line.
- src/renderer/src/Report.tsx, Saves.tsx: mount points.
- test/save-keep-choice.test.ts (settings and sentences), test/save-keep-copy.test.ts (save scenarios).

## Decisions and why
- Kept the vault and keepSaves; no second store.
- Dropped the question. The app already copied on open, and the owner lost saves once. Copying stays on, and "off" is kept per card.
- The old global switch (keepOnPlug) is still stored and still on the Saves tab, but copying no longer depends on it. Decide later whether to remove it.
- "Plugged in" is handled as "report opened", because this app has no plug-in event here.

## Tested
- save-keep-copy: first time, nothing changed, one changed, one missing, one emptied, one much smaller, all missing, no room, wrong clock (1970 date), two cards with the same name, same card in two readers, 5,000 saves, card byte for byte the same.
- Mutation: an emptied save wiping its copies makes the emptied-save test fail. Restored; 15 of 15 pass.
- save-keep-choice: settings kept after restart, damaged file moved aside, no temp file left.

## Not done or not tested
- Real app screenshots: the sample card is a sample, so copies and the notice are skipped there by design. The screenshots show no notice. Not verified visually on a real card.
- Not tested: an unreadable save (needs permissions that Windows doesn't enforce), a card pulled out half way (only checked that no temp file is left), a same-card-two-readers copy in the real app.
- Not checked on Windows.

## PR text
Not opened (brief: one push). Branch issue-142-auto-saves.

## If this breaks, look at
- The copy not running: KeepSavesAsk.tsx (the effect that calls keepSaves) and saves:keep in src/main/saves.ts.
- Copies dropping saves or replacing them: keepSaves in src/core/save-vault.ts; test/save-keep-copy.test.ts.
- Settings lost: save-keep-choices.json in the app data folder (a damaged one is renamed .damaged-, not deleted).
