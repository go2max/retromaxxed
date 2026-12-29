# 369: Friendly names and each card's history
**Wish:** keep results on the person's computer and let them name cards, so 20 cards are easy to pick.

## What it does
- A remembered card shows its friendly name in the sidebar, My cards and card choices. A card with no name shows a
  plain suggestion ("Games card, 125 GB"). Look-alike cards are told apart by size, then day, then number.
- Each finished speed test, file check, real-size test, fill and format is written to the card's history by one
  function (`recordJob`): date, time taken, result.
- The history page lists newest first, with a small speed chart. Every number is also written as text.
- My cards: "Find a card" (name, console or date) and an order by name or last seen.
- After a finished format, the card's page asks once: same card with a new life? Only Yes moves the history.

## Files
- src/core/card-label.ts, card-find.ts, job-time.ts: pure helpers (safe for the window).
- src/core/card-health.ts: fill and format kinds, time taken, format note, carry yes/no.
- src/main/tools/card-health.ts: recordJob and friends; start times in the four jobs; format.ts calls recordFormat.
- Window: App.tsx, card-notes.ts, my-cards/MyCards.tsx, card-health tool.
- Tests: card-label, card-find, card-history-jobs, card-carry. Help: cards-history.json.

## Decisions
- No second store: history stays in the card-health files (fingerprint key, bounded, damaged files set aside).
- A format leaves a note (old fingerprint, size, date). It matches by size only and needs a yes.

## Not done or not tested
- Smaller-than-stated cards are not a set-up problem line yet (the real-size test keeps that result).
- With two cards sharing one fingerprint, the history keeps its own label (no guess).
- Made-up pictures, no real card (the sample has no speed to test). Not run on Windows.

## Done when
- [x] Names in the card list, card choices and results (result screen uses its own label)
- [x] Speed tests, checks, fills, formats and set-up steps kept
- [x] 20 remembered cards searched and picked (card-find test)
- [x] Formatted card asks if it is the same card (card-carry test)
- [x] Look-alike cards not mixed up (card-label, card-carry tests)

## If this breaks, look at
- Names: labelsFor in src/core/card-label.ts; cardLabels in card-notes.ts.
- Missing history lines: recordJob in src/main/tools/card-health.ts.
- The new-life question: carryCandidates and carryHistory in src/core/card-health.ts.
