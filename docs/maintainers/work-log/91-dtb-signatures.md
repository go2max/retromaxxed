# 91: Community DTB signature list

**What it does.** Adds a list of known DTB files (matched by SHA-256) and shows, in the Hardware tab, one line per
start-up device tree: known, not listed yet, or could not be read. The list ships empty, because no public source
with a stated SHA-256 was found while building this.

**Files.**
- `data/dtb-signatures.json`: the list (empty).
- `src/core/dtb-signatures.ts`: shape check, lookup (known / unknown / unreadable).
- `src/main/tools/hardware-compare.ts`: `screenFiles` action and `screenFileStatuses`.
- `src/renderer/src/tools/hardware-compare/tool.tsx`: "Screen files on this card" section.
- `test/dtb-signatures.test.ts`: checks on the data and the lookup, with made-up entries.
- `docs/dtb-signatures.md`: format and how to add an entry.

**Decisions.**
- Matching is by bytes only. The file name never decides a match, because clones reuse names.
- A file that cannot be read is "could not be read", never "unknown" or "fine".
- A bad list is refused as a whole with a plain message. Nothing is matched against a broken list.
- Reads happen one file at a time, in the main process, when the tab opens. The busy flag is not used.
- Each line says "not listed yet … that is normal". Unknown is not shown as a fault.
- Table of entries is kept in JSON with snake_case keys, like the other data files.

**Not done or not tested.**
- No entries. Nothing was seeded, so every real file shows as "not listed yet".
- The app has no way to check a shipped list against a real handheld. The Hardware tab was not run in the real app.
- Only the start-up partition is checked. Files inside backups are not.
- Submitting entries from the app is #92. Panel detection from DTB contents is #4.

**If this breaks, look at.**
- "The community list could not be read" in the tab: `data/dtb-signatures.json` fails `readSignatureDb`. The message names the entry.
- A file shown as known that should not be: check the entry's hash and its source link, then `lookupBytes`.
- Lines missing for files that are on the card: `screenFileStatuses` returns null when the boot partition or its listing fails.
