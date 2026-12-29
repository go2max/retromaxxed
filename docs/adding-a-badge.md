# Adding a badge

Badges live in [`data/badges.json`](../data/badges.json). Adding one is a data change: no code, as long as it uses a measure the app already has.

Badges never expire or reset, and none should reward long unbroken play or streaks.

## The shape of a badge

```json
{"id": "early-bird", "title": "Early Bird", "how": "Start five sessions between 5 and 9 am.", "scope": "card", "measure": "hour-of-day", "from": 5, "to": 9, "goal": 5}
```

| Field | What it means |
| --- | --- |
| `id` | Unique. Lower case, digits and dashes, 2 to 40 characters, starting with a letter. Never change it once published. |
| `title` | Short and friendly, 2 to 30 plain (ASCII) characters. No names of real games, no trademarks. |
| `how` | One sentence on what to do, 5 to 90 plain characters. |
| `scope` | `"card"` for the whole card. `"game"` for each game; it shows once that game has been played. |
| `measure` | One of the measures below. |
| `goal` | A whole number in the measure's own unit (seconds, sessions, games, consoles, plays). |
| extra keys | Only where the measure needs them: `from` and `to` (hours 0 to 23), `console` (a console folder such as `gb`), `match` (a pattern for titles). |

A badge with a key its measure doesn't use, a duplicate `id`, or a bad value is left out, and the report says why. The test `test/play.test.ts` checks the file as a whole.

## Measures

| Measure | Scope | Counts | Notes |
| --- | --- | --- | --- |
| `seconds` | both | total time played | |
| `sessions` | both | finished sessions | |
| `different-days` | both | days with a play | Sessions with no known time don't count. |
| `hour-of-day` | both | sessions that start in the hours `from` to `to` | Local time. Wraps past midnight if `from` is later than `to`. No known time, no count. |
| `weekend` | both | sessions on a Saturday or Sunday | Local time. |
| `returned-after-others` | game | the most plays of other games between two plays of this game | Counted by the order of the records, not dates, because the handheld's clock is often wrong. |
| `number-of-games` | card | different games played | |
| `number-of-consoles` | card | different consoles played | Use it for "first time on a console" steps. |
| `one-console-games` | card | different games from one console | Needs `console`. |
| `one-series` | card | different games whose title matches | Needs `match`, a case-insensitive pattern. |
| `regions` | card | different known regions across games played | Regions come from brackets in file names. Only known ones count. |
| `recovered-games` | card | games that used to drop back to the menu and now start | From `games.jsonl`. |

A badge's `earnedAt` is the start of the play that reached the goal, or unknown if that play had no known time.

## Testing a badge

1. Add the object to `data/badges.json` and keep the list in a sensible order.
2. Run the tests:

   ```bash
   npx vitest run test/play.test.ts
   ```

The tests check unique ids, goals, length limits, and that every badge loads. Write one example for a new measure in `test/play.test.ts`. A new measure needs code in `src/core/play.ts`, plus a test.
