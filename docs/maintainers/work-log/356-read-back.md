# 356 Read back every write to a card

**What.** Each write to a card is written, flushed, read back and compared by SHA-256 before the file keeps its name
(`src/core/verified-write.ts`). A difference, short file, full card or pulled card is "not done": undo runs, or the old
bytes go back. "What was written last" is kept on this computer; **Check again** compares it with the card.

**Files.** New: `verified-write.ts`, `written-log.ts`, `main/tools/check-again.ts`, `renderer/.../check-again/tool.tsx`.
Changed: `changes.ts` (shared writers), `bring-over.ts` (log lines), `flash/format.ts` (test file), `main/tools.ts` (flush after each change).

**Decisions.** One atomic rename, then read back the final name; a mismatch removes the file or writes back the old bytes.
Card paths use "/". The log is named by partition sizes, not drive id or label.

**Writers on a card (before → now).**
| Writer | Before | Now |
|---|---|---|
| changes: small edits, records, new files | no read-back | read back, SHA-256 |
| changes: streamed unpack | CRC-32 and SHA-256, two reads | one read, both checked |
| changes: save, boot, theme replace | compare in memory | streamed read, old bytes restored |
| changes: moves (rename only) | no bytes written | unchanged |
| bring-over: copies | streamed SHA read back | unchanged |
| bring-over: manifest, history lines | appendFile, no read-back | appendVerified, cut back on mismatch |
| format check test file | no fsync, string compare | helper |
| handheld, play, game-tags, picker-copy, models | temp, fsync, compare | unchanged |
| flash image, card-speed, card-capacity | own proofs, timed probes | unchanged |
Computer-side writers (vault, app data, backups, settings, reports) unchanged.

**Cache (no admin).** Node cannot set F_NOCACHE (macOS, developer.apple.com fcntl man page) or
FILE_FLAG_NO_BUFFERING (Windows, learn.microsoft.com "file buffering"). Linux O_DIRECT exists in Node but needs aligned
buffers and some card filesystems refuse it: not used. What works: fsync, then "Check again" after a real Eject and
re-mount (`src/core/eject.ts`). Most likely the read then comes from the card; not guaranteed.

**Tests.** `test/verified-write.test.ts` (16), `test/written-log.test.ts` (10). Existing suites for changes, bring-over,
boot, start-logo, saves, free space, cheats and format: 1,966 tests pass in 96 files after the helper was fixed
(no existing test changed). Broke the compare once: 2 tests failed; restored.
Speed (this container): 1,000 × 1 KB 1.3 s → 2.9 s; one 500 MB file 3.5 s → 3.4 s. Old numbers are a model of the old pattern.

**Not done.** Real card runs; "Check again" with a filled list on the sample copy (only unit tests of its sentences);
40,000-file card; power-cut tests; a filled-list screenshot.

**If this breaks, look at** `writeVerified` in `verified-write.ts`, `failureOf` in `changes.ts`, the flush in `main/tools.ts`.

**PR text (not opened).** What: read-back helper and Check again. Tested: unit and existing suites. Not tested: real card.
Done when, "every write checks what it wrote": met for listed writers; "Check again on the sample copy with a list": not met.
