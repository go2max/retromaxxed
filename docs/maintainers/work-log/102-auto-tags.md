# 102 Bulk and auto tagging: rules

**What it does.** The Game tags tool has a new "Rules" section. A rule is one field (console, genre, region in the
file name, players, or year), a value from a list, and a tag. Preview shows how many games would get the tag and lists
them before anything is saved. "Save the rule and tag now" saves and runs it as one change with one Undo. "Run all
rules again" runs every rule. "Delete rule" removes the rule and leaves its tags on the games. Bulk add and remove on
ticked games was already there and is unchanged.

**Files.**
- `src/core/tag-rules.ts` (new): region from file names, matching, rule runs, the options list.
- `src/core/game-tags.ts`: reads and writes rules and two per-game lists; `previewTags` runs a change without writing.
- `src/core/edit-details.ts`: `readConsoleDetails`, read-only, tells "no list" apart from "list unreadable".
- `src/main/tools/tags.ts`: five new actions, every argument checked.
- `src/renderer/src/tools/tags/tool.tsx` and `tool.css`: the Rules section.
- `test/tag-rules.test.ts` (new).

**Decisions and why.**
- The file stays at format 1. Rules sit under `rules`; `fromRule` and `off` appear only when not empty, so a card
  with no rules is written as before. Older versions keep unknown keys, so they read the file and keep the rules. They
  do not run them, and they drop a game entry holding only an `off` list when they save. Accepted for now.
- A rule only adds. `fromRule` marks tags that came from a rule. `off` marks tags the owner took off a game; a rule
  never puts those back. Putting a tag on by hand clears both marks for that tag.
- Genre is a "contains" match on letters and numbers. Options show the genre values actually present.
- A game whose gamelist.xml can't be read is "unreadable", not "no genre". No gamelist is "lacking".
- Gamelists are read before the busy flag is taken; only the write holds it.
- Preview and save run the same code on a fresh read; a changed file is refused.
- Limits: 50 rules per card, values up to 100 characters.

**Not done or not tested.**
- No "remove tag where rule" action.
- Tests use made-up folders and gamelists. In the real app (sample card) Preview was checked; Save was not clicked.
- "Select all in the current filter" is not added.
- Players and year values are used as written; odd spellings are not joined.

**If this breaks, look at…**
- `applyRules` in `src/core/tag-rules.ts`: the `off`, `alreadyTagged` and `checkRule` checks.
- `parseTagFile` and `serialise` in `src/core/game-tags.ts`: `rules`, `fromRule`, `off`.
- `readConsoleDetails` in `src/core/edit-details.ts`: a list that stops reading shows as unreadable.
- `RulesPanel` in `src/renderer/src/tools/tags/tool.tsx`.
