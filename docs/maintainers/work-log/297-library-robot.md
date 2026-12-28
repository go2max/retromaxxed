# 297: Community library robot

**What it does.** The checker for the community library. A form in the library repository makes an issue with a save file. A scheduled, manual or new-issue run works through every open `library-share` issue that has no final answer, oldest first, up to 10 per run. Four steps: `prepare` reads and checks each form and file (no key); `vt` asks VirusTotal about the published bytes (the only step with the key); `finish` publishes, keeps the counts and queue, and writes the replies (no key); `reply` posts them, only after the push worked.

**Files.**
- `library/robot/src/check.ts`: the rules: form, one GitHub attachment link, zip and save checks, size list, limits, save identity, rebuilt zip, verdict.
- `library/robot/src/main.ts`: the four steps. Per-issue results are kept in `robot-out/<number>/`.
- `library/robot/build.mjs` and `check-share.mjs`: the build. The output has no machine paths and LF endings; a test checks both.
- `library/workflows/share.yml`, `library/issue-template/share.yml`: templates for the owner's repository. Nothing under `.github/` here.
- `library/docs/library-format.md`, `library/README.md`, `library/config.json` (publishing off), the seed data files.
- `test/library-robot.test.ts`: 47 tests with fakes.

**Decisions.**
- Queue from open issues, not from triggers. GitHub's default concurrency keeps one pending run and cancels older ones, so the workflow uses `queue: max`. Any run finds all open shares.
- Limits: paused, age and the person's limit are checked first. The person's first attempt counts once (retries don't count); the library total counts only shares that pass the file check, once.
- Duplicates by save identity (console folder plus sorted save-file SHA-256s), not by zip hash, so a new note or file name is not a new save. `removed.json` uses the same identity.
- Publish a zip rebuilt from the checked entries only; VirusTotal gets exactly those bytes.
- Date is the robot's day. Any thrown error becomes "later" for that issue only.
- One comment per outcome; a waiting share is retried up to 5 times, then stops with the label.

**Not done or not tested.**
- Attachment link pattern and one-redirect rule are not confirmed against a real GitHub attachment.
- VirusTotal analysis path `/analyses/{id}` not confirmed in docs (lookup and upload paths are).
- Report button and the three-report hide are not built (next change).
- Live GitHub queue and push behaviour are not tested; the tests use a fake GitHub and a simulated failed push.
- Break checks: removing the save-identity check at the prepare step is caught by the removed-save test; the same-save test still passes because the finish step also refuses a duplicate identity.

**If this breaks, look at.** `library/robot/src/main.ts` (`prepare`, `finish`, `reply`), then `library/robot/src/check.ts` (`saveIdentity`, `rebuildZip`, limit helpers). After a change, run `node library/robot/build.mjs` so the committed script matches.
