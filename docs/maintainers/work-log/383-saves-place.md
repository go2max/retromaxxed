# 383: Saves that land in the right place, and in-game saves written from the start

## What it does
- **New card:** the handheld app's install shows "Write in-game saves to the card: every minute" as a filled-in value, with the reason and a Change button (off, every minute, every 5, every 10). A yes to the install writes that value into the card's settings in the same step. "Not now" writes nothing. A setting already on the card wins.
- **Older card:** when the handheld's own report (`helper.json`, `"autosave": 0`) says saves are written only on closing, the Saves tab shows one quiet line with "Turn it on" and "Not for this card". "Turn it on" opens the Handheld page with the setting ready, so the existing save (its preview and history) writes it. "Not for this card" is kept per card in the app's data folder.
- Both places follow "Do it for me" (filled in, Change) and "Let me decide" (the field is open).

## Files
- `src/core/autosave-offer.ts` (new): the four values, the rules for the install and for the line.
- `src/core/handheld.ts`: `installHelper` takes the value; it adds the setting only when the card has none.
- `src/main/handheld.ts`: `handheld:install` takes the value (checked); `handheld:autosave-offer` and `handheld:autosave-dismiss` (per card, `autosave-asks.json`).
- `src/preload/handheld-api.ts`: the install argument and the two calls.
- `src/renderer/src/help-level/FilledIn.tsx`: optional `options` (a list for Change) and `open`.
- `src/renderer/src/handheld/AutosaveFill.tsx` (new), used in `HandheldTab.tsx` and `ClockMatch.tsx`.
- `src/renderer/src/handheld/useHandheld.ts`: the value, `startAutosave`, and what the install sends.
- `src/renderer/src/Saves.tsx` (the old always-on note is replaced by `AutosaveLine`), `src/renderer/src/Report.tsx` (passes the Turn-it-on action).
- Tests: `test/handheld-autosave-offer.test.ts`; `test/card-writers.test.ts` (two read-only channels listed).
- `docs/maintainers/filling-in.md`: one row.

## Decisions and why
- The value is sent only when the handheld app is not on the card yet. For an installed app, the install does not add the setting, so an update never changes a setting the person did not see.
- The line depends only on the report that says "off". "Not known" (no report, or a damaged `helper.json`) gives no line, rather than a guess.
- "Not for this card" is kept by the same fingerprint as the clock question. Two cards with the same sizes would share it; that is the limit of that key.
- The old note on the Saves tab was always shown. It is replaced, so the tab has no repeated text.
- `FilledIn` gained a list for Change, because the four values are not free text.

## Not done or not tested
- Not run on a real handheld: the setting is written to `settings.conf` and read by the handheld's own start script. Whether the handheld then writes saves every minute needs a real device (checklist #305).
- Theme and SSH install offers (`theme-video.ts`, `ssh-switch.ts`) still install without the value. They are tools, not the new-card offer.
- The move flow installs no app (it only chooses screen folders), so nothing is offered there.

## If this breaks, look at
- No value on a new card: `autosaveOffered` in `useHandheld.ts`, and `autosaveToInstall` in `src/core/autosave-offer.ts`.
- The line missing or repeating: `handheld:autosave-offer` in `src/main/handheld.ts`, and `readHandheldReport` in `src/core/handheld.ts`.
