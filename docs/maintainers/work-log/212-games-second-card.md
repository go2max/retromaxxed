# Issue 212: Put games on a second card

- PR: #217 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/games-card.ts` (new, the verdict), `src/core/bring-over.ts` (games mode of the same copy), `src/main/move-state.ts`, `src/main/move.ts`, `src/renderer/src/move/StepStartGames.tsx`, `text.ts`, `useMove.ts`, `src/preload/index.ts`

## What it does
In step 7 of "Move to a new system", the person picks where games go: the new system card, or a second card that holds only games. The app lists the cards plugged in; the person picks one. It never picks for them.

## Decisions and why
- A games card must be exFAT, one partition, no start-up files. The old card, a system card, another format and a computer drive are refused with a plain reason. Nothing is written to a refused card.
- A card named EASYROMS is accepted with a note suggesting a name such as ROMS2.
- The copy reuses the same engine as before: no replacing, every copy checked, a stopped copy resumes without copying twice.
- The games card is checked again just before the plan and again inside the copy.
- Old card is recognised by size and layout, not drive id.

## Not done or not tested
- Tests: `test/games-card.test.ts` (32 tests), plus bring-over, move-state and move-text tests. Linux only.
- Not tried on a real handheld. The "put both cards in" steps are text only.

## If this breaks, look at…
- Card refused wrongly: `src/core/games-card.ts`, then `test/games-card.test.ts`.
- Copy problems: `src/core/bring-over.ts`. Wording: `src/renderer/src/move/text.ts`.
