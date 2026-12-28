# 297: Submission status (robot side)

**What it does.** The library robot now keeps one status per save in `library/status.json`: waiting (with its place in the queue), being checked, needs a person, accepted, denied (with a fixed reason and whether it can be sent again) or removed. A second issue for the same save gets the holder's status as its reply and is closed, at every stage.

**Files.**
- `library/robot/src/status.ts` (new): the pure part. Allowed moves, who holds a save, queue order, the fixed sentences, the public line, and the split by first hex character over 5 MB.
- `library/robot/src/main.ts`: each queue entry keeps a record; prepare and finish change records only through `move()`; `writeStatus()` builds `status.json` last, from `index.json`, `removed.json` and `state/queue.json`.
- `library/robot/check-share.mjs`: rebuilt with `node library/robot/build.mjs`.
- `library/status.json` (new, empty), `library/workflows/share.yml` (commits the status), `library/docs/library-format.md`, `library/README.md`.
- Tests: `test/library-status.test.ts` (new), `test/library-robot.test.ts` (flow tests added; two sentence expectations changed).

**Decisions.**
- status.json is derived, never the only copy. A crash or a failed push leaves the last committed file, which matches the committed queue and index.
- Reasons that were not about the file (account age, limits, the malware box, form, attachment, download, paused) set `resend: true`, so they never block the file.
- The status sentences replace the old "later" and "thank you" texts for held and waiting replies. Accepted still uses the thank-you sentence.
- Records are kept in `state/queue.json`, so status.json can always be rebuilt from the committed files.

**Not done or not tested.**
- Nothing in the app reads status.json yet (no "My submissions" screen).
- No real GitHub run: the workflow's commit line is changed but not run.
- A crash between two writes inside one run is covered by construction (status is rebuilt from the files), not by a kill-test.

**If this breaks, look at.** `admit()` and `holders()` in `status.ts` (who holds a save), `settle()` and `recordFor()` in `main.ts` (which move happens at which outcome), and the commit line in `library/workflows/share.yml`.
