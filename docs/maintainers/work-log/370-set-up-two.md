# 370: Set up two cards at once (pair module)

## What it does
`createPair` in `src/main/new-cards-pair.ts` prepares the system card and the games card at the same time, each in its own controller. It is not wired to the page yet, so the guided set-up still runs one card at a time.

- Proves the two cards are different first (`src/core/two-readers.ts`), and that neither is the old card. Refusals say why in plain words.
- Each side sees only its own card. Its card is matched by mark (`src/core/card-mark.ts`) at every look; a card swapped under its id is "gone".
- Each side saves to its own file: `<data>/new-cards-pair/<side>/new-cards.json`. The single flow's file is not touched.
- One app busy flag for the pair: taken by the first job, given back by the last.
- Events go to one side by name. Each card needs its own ERASE.
- `result()` says how each side ended (done, failed, stopped, pulled) and gives the single flow the state to carry on with: both done goes to the step after the games card; otherwise the first step not done, with the other card's print kept.

## Files
- `src/main/new-cards-pair.ts` (new)
- `test/new-cards-pair.test.ts` (new, 13 tests)
Existing files are unchanged.

## Decisions
- The controllers are used as they are. Each starts with an `app-restarted` event; on an idle seeded state it changes nothing, so no change to `src/main/new-cards.ts` was needed.
- The swap check is in two places: the wrapper's mark check and the controller's own ERASE check (`confirmed-card.ts`). Tests pass with the wrapper check removed, because the controller's check catches the same case first.
- A mark is moved to the card as read back after a checked write only when the size is unchanged.

## Flash lock per card (step 1)
- `tryAcquireFlashLock(cardId?)` in `src/core/flash/lock.ts`. Without an id: the old rule. With an id: refused for the same card or while an app-wide lock is held. Two cards only inside a pair: `new-cards-pair.ts` issues a permit naming its two ids (`issuePairPermit`) and runs its card actions in `runAsPair`. Holds are a set; `isFlashRunning()` and `assertNoFlash()` see any hold.
- Callers pass the card id: `helper-job.ts` (`opts.cardId`), `index.ts` and `format.ts` (`request.target.id`).
- Job folders are made by `mkdtemp` (unique), each with its own token; Stop writes the cancel file in its own folder and aborts its own signal. `index.ts` keeps one `running` for the classic flash only; the pair never uses it.
- Tested in `test/flash-pair-lock.test.ts`: refusals, the permit scope, and two real `runHelperJob` calls overlapping under the pair with a fake runner.

## Not done
- Not wired to the guided set-up page yet (step 2). "Guided set-up prepares both cards at once with two readers": not met.
- Not tried on a real handheld or a real card reader.

## Tested
- `test/new-cards-pair.test.ts`: refusals (same size, same id, not in one list, old card); both finish and overlap in time; one ERASE per card; app busy flag taken once and released once; refused busy flag refuses both; swapped cards written neither; same-size card swapped under an id is gone; a card pulled; a failed write; Stop on one card.
- new-cards (12 files, 196 tests), two-cards, card-locks, card-mark (57 tests), house tests (247), `tsc --noEmit`, `npm run build`: all pass.

## Pull request text (not opened, per owner's rule)
What: a pair module for two card controllers, not yet on the page.
Done when: "two fills, and a fill beside a system write, run at the same time in a test": met with fakes only. "Guided set-up prepares both cards at once with two readers": not met (no page, real writes blocked by the flash lock).

## If this breaks, look at
- `createPair` and `sideHost` in `src/main/new-cards-pair.ts`: the mark check in `findCard`, and `written` for the mark update after a write.
- `carryFor`: which step the single flow goes back to.
- The flash lock in `src/core/flash/lock.ts`, if two real writes report "busy": check the permit scope in `runAsPair`.
