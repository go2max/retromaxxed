# Issue 7: Recognise a one-card or two-card setup

- PR: draft, into `c-/ecstatic-volta-v4po0r`
- Files: `src/core/card-kind.ts` (new: kind words, pairing, corrections file format), `src/core/scan.ts` (ROMS2 recognised, unreadable folders make a card unknown), `src/core/types.ts` (`realLabel`, `detectedLayout`), `src/main/card-kinds.ts` (new: saves the person's choice), `src/main/index.ts` (`cards:kinds`, `cards:set-kind`, `cards:scan` applies the choice), `src/preload/index.ts`, `src/renderer/src/CardKind.tsx` (new), `src/renderer/src/Report.tsx`, `src/renderer/src/App.tsx`, `src/renderer/src/styles.css`, `test/card-kind.test.ts` (new, 17 tests)

## What it does
Each card is one of: system and games, system only, games only, unknown. The card list shows the kind in words under each card. With two cards, each says "Goes with ..." and the system card links to the games card. With three or more cards, nothing is guessed: each candidate says "Choose which card holds the games". With only the system card, it says "The games may be on a second card", with a "Why?" disclosure. The person can change the kind on the report; the choice is kept per card.

## Decisions and why
- A card named ROMS2 with no game folders is "games only", with the note "a new games card, still empty". Its real name is kept in `realLabel`, and the app still uses EASYROMS inside, so stored keys do not change.
- A folder that can't be listed makes the card "unknown", with the reason in the notes. A missing folder is not treated as empty.
- The choice is stored by the Saves fingerprint (size and partition sizes), not by name or drive id, in `card-kinds.json` in the app's data folder. A damaged file is moved aside with a dated name, never deleted, and counts as no choices.
- Pairing only runs on exactly two cards. Anything more is "choose".

## Not done or not tested
- Screenshots (light 1080, dark 640) were taken with the test app's card handlers replaced by made-up cards (src unchanged). Not tried with two real cards.
- The picker: "the user picks which games folder to use" is met as a link. On the system card, "Games, Saves and Artwork are on ROMS2" opens that card, which is enough. The app does not pick a games folder by itself, and nothing is chosen for the person.
- Saves summary and the card-errors list show the card's own name (ROMS2) through `shown`, a display-only field. Stored keys and backups still use the EASYROMS label.
- The corrections file: the read and write logic in `src/main/card-kinds.ts` is not unit-tested (it needs Electron). The "survives a restart" test checks the saved text reads back the same.
- Backup and History names were not checked by hand.

## If this breaks, look at…
- A card shows the wrong kind: `src/core/scan.ts` (`scanCard`, `findGamesPartition`), then `test/card-kind.test.ts`.
- "Goes with" wrong: `pairCards` in `src/core/card-kind.ts`.
- A choice is lost: `src/main/card-kinds.ts`, then the file `card-kinds.json` in the app's data folder.
