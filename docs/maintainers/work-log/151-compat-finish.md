# 151: Game Compatibility Guide, finishing pass

## What it does
The "How well do my games run?" screen lists the games on the card. Each game with a result in the bundled guide shows its rating, system, tested date, tester, emulator, settings and source. A game with no result says "Not tested yet".

This pass changed how a name match is shown:
- A result whose name is exactly the game's name (or its file name without the ending) shows with no extra label.
- A result found only by a similar name (for example a region tag or a different file ending) says "Probably this game".

## Files
- `src/core/compatibility.ts`: each result gets `match: exact | similar`; each game gets `matched: none | exact | similar`.
- `src/core/compatibility-format.ts`: `MATCHED_BY_NAME` replaced by `PROBABLY_THIS_GAME`.
- `src/renderer/src/tools/game-guide/tool.tsx`: shows the label above similar results only.
- `test/compatibility.test.ts`: exact, similar and mixed cases.
- `docs/compatibility-guide.md`: new wording, and a "Other lists" section with links only.

## Decisions and why
- No data was added. The only public per-game sources found for N64, Dreamcast and PSP are Google Sheets linked from the R36S repository. That repository says the results were made on RK3326 (R36S) with ArkOS, but it shows no licence, and its own text asks people to ask the authors before copying data. So the issue's rule ("ask before copying") blocks the seed entries. Links were added instead.
- Exact means the names are equal after trimming and lower-casing. Region tags are not stripped for the exact check, so "Game (USA)" against "Game" is "similar".
- Matching still uses the existing name key, so the set of matched games did not change.

## Not done or not tested
- No seed entries. Needs permission from the R36S list authors, or another licensed source.
- The PSP, N64 and Dreamcast files are still empty lists.
- Not looked at in the real app. The screen change is one label; the tests cover the labels.

## If this breaks, look at
- The label is wrong: `isExactMatch` in `src/core/compatibility.ts`.
- A game shows nothing: `resultsFor` and the key in `keyFor`.
- The data check fails in CI: `src/core/compatibility-format.ts` and `test/compatibility-data.test.ts`.
