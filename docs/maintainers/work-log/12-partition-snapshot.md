# 12 Partition table snapshot (part 1 and 2)

**What it does.** Reads a card's partition table (MBR or GPT) from its first and last sectors and works out where each partition starts and how big it is. It can save that as a snapshot file in the backups folder: a readable text part, then the raw sectors. It never writes to a card.

**Files**
- `src/core/partition-table.ts`: the reader and parser. It takes a reader function, so it never opens a disk.
- `src/core/partition-snapshot.ts`: the readable text, the file format, and the save (temp file, sync, read back, publish).
- `test/partition-table.test.ts`, `test/partition-snapshot.test.ts`: tests on plain files.
- `test/partition-disk.ts`: builds pretend MBR and GPT cards. Tests only.

**Decisions and why**
- Every offset and count is checked against the card size before use. Anything unknown or failing a check gives "could-not-parse", and the raw sectors are still saved.
- A failed read is its own result ("read-failed"). It is never shown as "empty" or as a good table.
- GPT header and partition-list checksums are checked (CRC-32).
- A name from the card is cleaned of control characters and capped. A file name is made safe for Windows (no `<>:"/\|?*`, no reserved names).
- The snapshot is published with a hard link, not a rename. A rename would replace an older file with the same name. If links are not supported, it falls back to a copy that refuses to overwrite. Names get " (2)", " (3)" and so on.
- A backups folder that is a link is refused.
- Raw bytes saved: the first 34 sectors and the last 34 sectors (17 KB each).
- File system is not read from the table, and the text says so. Nothing guessed.

**Not done**
- Step 3: taking the snapshot inside the card writer helper before it erases a card. Not built. It needs a change to the job file (new field, digest, validation), a new result field, and a way to save the file without the helper (which runs as root) writing into the user's folder. That is more than a small change, so it was left out.
- No restore. No screen.
- Not checked against a real OS disk tool (none is installed here). Checks are on pretend files only.

**If this breaks, look at**
- "could not parse" on a good card: `parseHead` and `parseGpt` in `partition-table.ts`. Check the offsets against the GPT spec.
- A snapshot that is not saved: `saveSnapshot` in `partition-snapshot.ts`. Each step returns a reason.
- A file name that is refused on Windows: `safeNamePart`.
