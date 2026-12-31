# Community library: the owner's setup

This folder is the whole content of the public library repository. Copy it into a new, **public** repository (the library must be public, so the app can read it without a password).

## Steps

The owner's steps are the six in `OWNER-STEPS.md` (this folder's ready copy writes that file). The same list is in the app's `docs/maintainers/open-the-library.md`.

The repository needs the labels `library-share`, `library-game`, `library-mark`, `library-takedown` and `check-later`, and the forms and workflows in `.github/`. Testers' rules are in `docs/testers.md`.

## The switch and the limits

- To stop all publishing at once, change `"publishing"` to `false` in `config.json` and commit it. Waiting shares stay waiting.
- A share that can't be checked yet (VirusTotal down, over its limit, or unfinished) gets the `check-later` label and is retried by the next run. After 5 tries it stops, keeps the label, and a maintainer looks at it.
- Daily limits are in `config.json`. The counts are in `state/limits.json`, which the robot commits.
- To remove an item, add its `id`, `sha256` and `save` (all three are in `index.json`) to `removed.json` and commit it. `save` is what stops the same save from coming back. Also delete `files/<sha256>.zip`.

## Protecting main

`ruleset.json` is the ruleset for the library's `main` branch. Create it in the repository under Settings, then Rules, then Rulesets, then New branch ruleset, with these settings and nothing else:

- Ruleset name: `Protect main (library)`. Enforcement: Active. Target: the default branch.
- Rules turned on: Restrict deletions, Block force pushes, Restrict updates.
- Bypass list: add only the **GitHub Actions** app (choose it in the list; nothing else). This is the one way the robot can push.
- Turn off every other rule, including "Require a pull request". The robot commits directly, and that is the point: only the robot writes the library.

The file lists the same three rules, with `bypass_actors` empty. The owner adds the bypass in the page, not in the file, because the file never holds an account or an app number. Test: the robot's first run after the ruleset is on must push. If it does not, the bypass is missing.

Who can see what: the library is public. The bad-submission record (see `POLICY.md`) is in a private repository, which is made by the owner and written only by the robot's token.

Policy and take-down: [POLICY.md](POLICY.md). The app shows the same VirusTotal sentence before a save is sent: "If you send this save to the shared library, its file goes to VirusTotal and to its partners, who check it for viruses, before anything is listed."

## Submission status

`status.json` says, for every save, whether it is waiting in the queue (with its number), being checked, needs a person, accepted, denied (with the reason, and whether it can be sent again) or removed. The robot writes it on every run, after the other files, and it is in the same commit. If it is ever wrong, delete it and run `node robot/check-share.mjs status` from this folder: it is rebuilt from `index.json`, `removed.json` and `state/queue.json`. Over 5 MB it is split into `status/<c>.json` by the first hex character. Details: `docs/library-format.md`.

## Rebuilding the robot

`robot/check-share.mjs` is built from the app's code. It is never edited by hand. To rebuild it, run `node library/robot/build.mjs` in the app repository, then copy the new file here. The app's tests fail if the two differ.

## Known gaps

- Only Game Boy Advance saves are listed for now.
- The workflow's queue is `queue: max`. GitHub's default keeps only one pending run; the schedule would still pick up work either way.
- The attachment link pattern is the one GitHub's user-attachments addresses use. Check it with a real attachment before you open the library, and change the pattern in `robot/src/check.ts` if it differs.
- A maintainer must look at any item with the `check-later` label after it has stopped. Nothing waits forever in silence.
