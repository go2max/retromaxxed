# 369: Two identical cards keep their own saves and names

**What it does.** Two cards of the same make and size used to share one folder of kept saves on this computer, and one
name. Now a card with volume ids has its own key (sizes plus volume ids). Its folder is found by that key. When an
older folder of the same size exists, the Saves tab asks "Is this the card called …?" once. The answer ("Yes",
"No, it's another card", "Not sure") is kept in the card's own folder. Names in My cards follow the same key.
After our own writes (new cards, format, move) the card's new volume ids are linked to its folder.

**Files.** `src/core/save-vault.ts` (key, folder choice, answers, question, link after write); `src/core/my-cards.ts`
(card key in records, identity); `src/core/saves-view.ts` (same-size flag); `src/main/saves.ts` (two calls);
`src/preload/saves-api.ts`; `src/renderer/src/CardQuestion.tsx` and `card-question.css`; `Saves.tsx`; `Report.tsx`;
`MyCards.tsx`; `src/main/format.ts`, `move.ts`, `new-cards.ts`, `index.ts` (link after write). Tests:
`test/card-answers.test.ts`, `card-after-write.test.ts`, `card-names-two-cards.test.ts`, `shared-size-line.test.ts`,
and changes to `card-folder.test.ts` and `card-writers.test.ts`.

**Decisions and why.**
- "Other" is kept per old folder, so a second identical card is still asked. "Not sure" is asked again on a later day.
- A damaged answers file counts as no answers. It is moved into `damaged/` on the next answer, never written over.
- Reading never repairs or moves anything. Only "Yes" writes the old folder (its link record, through the lock).
- An older record in My cards (no key) is asked about, not matched silently ("older-record").
- Nothing is linked while a question is open: the old copies may be another card's.
- Old copies are listed read-only. A restore from them shows the sentence "It isn't yet known that the old copies…".

**Not done or not tested.**
- The put-back from old copies is not a separate step: it uses the existing preview and its one confirm.
- The format, move and new-cards call sites are not run end to end; the link itself is tested in `card-after-write`.
- Kind corrections (`cards:set-kind`) are still keyed by sizes only. Not in this issue.
- The question pictures are from a harness with fake data (`work/hunt-9/shots`), not from a real card.
- `card-problems-tool` fails "duplicates" on the base commit too (not from this branch).

**Pull request text (not opened; the coordinator tests branches together).**
What: as above. Tested: save, vault, card-name, history and house tests; `check-start`; `npm run build`.
Not tested: a real card or a real handheld. Done-when table: not written (no issue text read in this run).

**If this breaks, look at** `resolveCardFolder` in `save-vault.ts` (which folder a card uses and the question state),
`identify` in `my-cards.ts` (which record a card matches), and `linkAfterWrite` (the link after a write).
