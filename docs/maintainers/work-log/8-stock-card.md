# 8: Stock card warning banner

## What it does
On a card's Overview tab, a calm box says "This may be the card that came with your handheld" and lists the reasons.
It offers "Back up this card" (opens the Backup tab), "This is my stock card", "It isn't a stock card" and "Hide this message".
Those choices are remembered per card on this computer.

## Files
- `src/core/stock-card.ts`: the matching rules, the card key and the choices format. Pure, tested.
- `src/main/tools/stock-card.ts`: the `status` and `set` actions. Reads the start-up files, writes one small choices file.
- `src/renderer/src/StockCardBanner.tsx`: the box.
- `src/renderer/src/Report.tsx`: puts the box at the top of Overview (a few lines).
- `test/stock-card.test.ts`: 19 tests.

## Decisions and why
- **No signatures yet.** `STOCK_SIGNATURES` is empty. The issue names no source for any stock-card fingerprint, and the brief says not to invent one. So the banner never shows on real cards until someone adds an entry with a real source.
- **Layout, system markers and card size are not triggers.** A clean card flashed from a known project looks the same on these, so they can't tell stock apart.
- **Match on start-up file hashes or exact partition sizes.** Both are read from the card and both can be tested.
- **Unreadable means no claim.** If the start-up files can't be read, signatures that need them don't match. Nothing says "fine" or "stock".
- **Remembered by size.** The key is the drive size plus the sorted partition sizes. Never the drive id, reader name or label. If any size is unknown, there is no key and no banner.
- **Choices go to userData**, not the card, so the card is never written. Written to a `.tmp` file, then renamed.
- **Main tool, not a Tools tab entry**, so the window can call it with `runTool` without editing shared files.

## Not done or not tested
- No real stock card was available. Nothing has been shown to match one.
- The banner was not looked at on screen. It is hidden for every card today, so there was nothing to see. The build passes.
- The main tool has no automated test: it needs Electron. Its logic is in `stock-card.ts`, which is tested.
- A choice can't be undone from the window. Editing `stock-card-choices.json` in the app's data folder clears it.
- The older "Is this the card that came in the box?" note is unchanged. It may now sit beside this banner. Decide later whether to keep it.

## If this breaks, look at
- Banner never shows: check `STOCK_SIGNATURES` is filled in and its hash or sizes match the card's real values.
- Banner shows on the wrong card: check `cardKey` and `stockReasons` in `stock-card.ts`.
- Choice forgotten after reinsert: the sizes changed. Compare the keys in `stock-card-choices.json`.
