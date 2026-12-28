# 297: Community library robot

**What it does.** The checker for the community library. A form in the library repository sends a save file. Three steps check it: `prepare` reads the form and the file and applies the rules; `vt` asks VirusTotal about the file's hash (the only step with the key); `finish` publishes the file and adds one line to `index.json`, or writes a fixed reply. No submitted text is ever put in a reply or a shell command.

**Files.**
- `library/robot/src/check.ts`: the rules (form, attachment, zip, save checks, size list, limits, verdict).
- `library/robot/src/main.ts`: the three steps and their files in `robot-out/`.
- `library/robot/src/size-rules.json`: exact save sizes per console, each with a source. Only Game Boy Advance is listed.
- `library/robot/build.mjs` and `check-share.mjs`: the build. `check-share.mjs` is one plain script made from the app's own share code (`src/core/share-format.ts`, `share-zip.ts`, `saves.ts`, `consoles.ts`).
- `library/workflows/share.yml`, `library/issue-template/share.yml`: templates for the owner's repository. Nothing under `.github/` here.
- `library/docs/library-format.md`, `library/README.md`, `library/index.json`, `library/removed.json`, `library/config.json`.
- `test/library-robot.test.ts`: 39 tests with fakes for GitHub and VirusTotal.

**Decisions.**
- The robot is split in three so the key is only in the VirusTotal step, and that step reads the hash and a consent box, never the form.
- Only "clean" publishes: the analysis must be finished, at least 30 engines must answer, and none may say malicious or suspicious. Anything else waits with a `check-later` label.
- The build bundles the app's share code rather than copying it. Package code is left out with tree-shaking so the script stays small (about 240 KB).
- Refusals come from fixed sentences (`REASONS`), so the reply never repeats what someone typed.

**Not done or not tested.**
- The attachment link pattern (`github.com/user-attachments/...`) and the one-redirect rule are not in GitHub's docs page I read. They are a guess to check with a real attachment.
- The VirusTotal analysis path (`/analyses/{id}`) is not confirmed. The lookup and upload paths are.
- Reports (three people hide an item) and the switch's UI are not built. The switch is `publishing` in `config.json`.
- Nothing was run against GitHub or VirusTotal, as the brief asked.
- Concurrency is set in the workflow file, not tested.

**If this breaks, look at.** `library/robot/src/check.ts` (`verdict`, `readShare`, `saveProblem`, `ATTACHMENT`), then `library/robot/src/main.ts`. After any change to these files, run `node library/robot/build.mjs` so the committed script matches; the test "the committed check-share.mjs is the build" fails otherwise.
