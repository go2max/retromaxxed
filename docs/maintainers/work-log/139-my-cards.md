# Work log: #139 My cards

## What it does
On the start screen (no card open), a "My cards" list shows the cards the owner chose to remember: name, kind
(system, games, or both), games and saves counted, size, and "last seen". One search covers the games on all of them.
Each result says which card it is on and whether that card is plugged in.

- Nothing is remembered until "Remember this card" is pressed and a name is given.
- On each plug-in, a known card is read again in the background, and its record is updated.
- Same save on two cards with different bytes: pointed out with both dates. Nothing changed.
- A read that didn't finish keeps the old record, marked "last update didn't finish".
- A damaged record is moved to `damaged/` and said so. Rename, merge and forget ask first.

## Files
- `src/core/my-cards.ts`: reading a card (never writes), identity (`identify`), records on disk, clashes, search.
- `src/main/tools/my-cards.ts`: card actions (remember, refresh, resolve) through the Tools channel; list, search,
  rename, merge, forget through `my-cards:run`. Ids only, never paths.
- `src/preload/index.ts`: one line, `myCards`.
- `src/renderer/src/my-cards/MyCards.tsx` and `my-cards.css`: the panel. `App.tsx` mounts it, hidden while a card is open.
- `test/my-cards.test.ts`: 22 tests.

## Decisions and why
- "Ask, never merge": a fingerprint match is trusted only if at least half of the console folders and at least half of
  the games are in common. Two remembered cards with one fingerprint always ask.
- The fingerprint is the existing `fingerprintOf` (sizes only). It is a hint, not an identity.
- The record file name is the random id, never the card's name, so no name can point at another path.
- Saves are compared by hash of their bytes. Records hold no bytes.
- Merge moves the other record to `merged/`. Forget removes only its own record file.
- The background read checks the busy flag briefly, then reads without holding it.

## Not done or not tested
- Not tested on a real card or reader. The refresh-on-plug-in path and "Remember this card" were not run end to end.
- The start-screen screenshots use hand-written records, so they show the list and search, not remembering.
- Identity can't tell a card apart if its partition sizes change (for example after reformatting). It asks, or it says new.
- Clashes are checked only for saves with the same console and save name.

## If this breaks, look at
`identify` in `src/core/my-cards.ts` for wrong matches, and `takeSnapshot` for "couldn't read" being shown as fine.
For a list that doesn't update, look at the `pump` queue in `MyCards.tsx`.
