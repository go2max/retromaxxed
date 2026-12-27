# Adding a log rule

The app reads the logs a handheld leaves on its SD card and points out known problems. Each problem is a rule in [`data/log-rules.json`](../data/log-rules.json). You don't need to change any code to add one.

Only add a rule when you are sure what the message means. If you aren't, leave it out and say so in the pull request.

## The shape of a rule

Here is one rule, from the file:

```json
{
  "id": "no-space",
  "pattern": "No space left on device",
  "title": "The card is full",
  "meaning": "The card has no room left, so a save, backup or update could not be written. A write that fails this way can leave a file half written.",
  "fixes": [
    "Back up your saves and settings first (Backup), so a half-written file can't cost you anything.",
    "Set aside games you don't play. This moves them off the card; nothing is deleted."
  ],
  "goTo": "games"
}
```

| Field | What it means |
| --- | --- |
| `id` | Unique, short, lower case with dashes. It never changes once published. |
| `pattern` | A regular expression. It is case-insensitive. Double every backslash in JSON. |
| `title` | Plain words that say what is wrong, such as "The card is full". |
| `meaning` | One or two plain sentences on what the message means. May contain `{1|fallback}` to show captured text, such as a library name. |
| `fixes` | Ordered steps, most useful first. Each is a full sentence. |
| `goTo` | `"backup"`, `"games"` or `null`. The app screen that helps. |
| `where` | Optional. A list of `"start-up"`, `"games"`, `"system"` or `"computer"`, for rules that only apply to some logs. Leave it out to match everywhere. |

A line that matches a rule is shown at least as a warning. Lines are read as text, so plain words are safest. Keep patterns simple: each one is run on every line, and a line is cut to 2,000 characters before it is checked.

## Writing good fixes

- **Start with backing up** whenever the message could mean the card is failing. Read-only, input/output errors and structure damage all start with a backup step.
- **Say what the person can do**, using only what the app can do: back up saves and settings, find duplicates, set games aside and eject safely.
- **Never** tell people to format, delete, erase, wipe, restore, download, or run anything as root. Don't put links to download sites in a fix.
- **Be honest.** Use "often" or "may" when a cause isn't certain. Don't promise a fix will work.

## Testing a rule

1. Add the rule to `data/log-rules.json`.
2. Add a line that matches it to the example table in `test/logs.test.ts`, under "makes every rule fire on a realistic example line". Use a line the handheld's own scripts print, or one you have seen in a real log. Do not copy private logs.
3. Run the tests:

   ```bash
   npx vitest run test/logs.test.ts
   ```

The tests check that every rule has valid fields, that its fixes are safe, and that it runs quickly on a very long line.

## Good and bad examples

A good rule is one a maintainer can confirm from the message alone, such as `Permission denied`.

A rule to leave out is one that could match harmless text. For example, the bare word `error` would match `0 errors`, so the level rules in code handle those phrases instead.

## Sharing text

When someone shares a log from the app, names, network details, keys and addresses are removed first. If you add a new kind of secret that shows up in logs, add a removal step next to the others in `src/core/logs.ts` and a test for it. Use fake values in tests: build them at run time from pieces, and use `example.com` addresses.
