# 365: real steps for "Set up my new cards" (copy, look, games, speed)

**Status:** the old card's copy, the system write, the look and the games card are built. The old card is never written.
The new cards' speed is measured and stored. The old card's speed is not measured, so there is nothing to compare yet.
Nothing has run on a real card, a Mac or Windows.

## What it does
- **Old card copy** (`copyOld`): a copy job for the copy helper. The helper unmounts, copies, checks, mounts again.
- **System write**: the composed job, with `sourceCard` = the old card as it was copied (saved as `copy.source`). A check
  before any helper starts (`systemWriteRefusal`) refuses the old card, under the same disk id too.
- **Look** (`src/core/look-copy.ts`): tools, BIOS, themes and 4 settings files of the handheld folder, read back.
  Games, history and the handheld app are never copied. The app is not put on the card here (owner's rule: ask first).
- **Games** (`writeGames`, `copyGamesTo`): the app's `formatGamesCard`, label ROMS2. Then the fill (saves, then the rest),
  read back, Spotlight marker before the copy, eject.
- **Speed** (`src/core/new-cards-speed.ts`): the app's speed test on each new card, after its check.

## Decisions
- Cards are recognised by size and partition table from the OS listing, not by reading the raw card (no permission).
- Tokens are 32 random bytes (the job check wants 64 hex characters).
- Tools come only from the look (`includeTools`). A normal fill still leaves them out.
- Stop or pulled card: the system card, the games card and the look keep their state (`lookPending`, `gamesPending`).
  Going on never writes or formats again; finished files are not copied again.
- A game that differs on read back is moved aside (`setAsideRows`), never overwritten. A save that differs is not moved.
- The marker is written before the games are copied (not after the read back, as the brief's order said), so Spotlight
  cannot index the card while it fills.
- Old card speed: not measured. The test writes first, and a fair read needs a cache-skipping read the helper does not do.
- `RealDeps.writesEnabled` is for tests only. The app does not pass it.

## Not done
- Old card speed and the compare view. The page shows no new-card speed yet.
- Ledger entry for the games fill (the format path writes one; this fill does not).
- The page does not ask for the card's name, so a games card with files on it is refused by the format's name rule.

## Tests
- `new-cards-real-work` (15), `new-cards-games-copy` (5), `look-copy` (9), `new-cards-speed` (3), and the new-cards main,
  practice and state tests (all pass).
- Protections taken out once: old-card guard (3 fail), copy helper call (6 fail), tools gate (1), damaged-theme rule (1),
  resume formats again (1), computer-folder refusal of speed (1).

## If this breaks, look at
`systemWriteRefusal`, `sameCard`, `copyOld`, `runLook`, `writeGames`, `copyGamesTo` in `src/main/new-cards.ts`;
`copyLookFromCopy` in `src/core/look-copy.ts`; `judgeCard` and `nextState` in `src/core/new-cards.ts`;
`walkCardCopy` (look mode) in `src/core/fill-card.ts`.
