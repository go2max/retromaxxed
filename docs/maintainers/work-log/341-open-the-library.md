# Issue 341: opening the shared library (what is built, what waits for the owner)

## What it does

Makes everything around the public library ready, so that opening it is a matter of minutes for the owner. The
repository itself is not created here: only the owner can make it.

- A library policy and take-down page: `library/POLICY.md`.
- The main-branch ruleset as a file, `library/ruleset.json`, with the exact settings in `library/README.md`.
- The VirusTotal and partners sentence, in the app before a save goes on (`VIRUS_NOTICE` in `SaveShare.tsx`, also on the
  library page) and on the share form (`library/issue-template/share.yml`).
- A private record of refused, stopped and malicious submissions: `library/robot/src/records.ts`. Keeps only account
  number and name, checksum, day, result and reason. Refuses any other field. Drops records after 365 days.
- The one switch: `"publishing": false` in `library/config.json` (already there; tested).
- #302 pieces: the game form (`library/issue-template/game.yml`), the open-licence list, file size and header checks
  for Game Boy, Game Boy Colour, Game Boy Advance, NES and Mega Drive, the commercial-title check, the owner check,
  the tester rules (two testers, 90 days, 20 minutes, stop on an advert or demo), the reminders at 12, 48 and 72 hours,
  and the weekly check's decisions (`src/core/indie-games.ts`). The "Indie tester" switch on the library page, off and
  disabled while the address is empty (`src/core/library-address.ts` holds the address).
- A rehearsal of the whole library path with made-up files and fake answers: `scripts/library-rehearsal.mjs`, 21 steps,
  exit 1 on a fault. Also run by `test/library-rehearsal.test.ts`.
- The owner's steps: `docs/maintainers/open-the-library.md`, ten numbered steps.

## Decisions

- The bad-submission record goes to a private repository the owner creates. The code only defines what is kept; it is
  not yet written by the robot's workflow.
- The ruleset lists no bypass actor in its file, because the file never holds an account or app number. The owner
  adds the GitHub Actions bypass in the page.
- Indie games are not yet wired into the robot's run. The rules are pure functions with tests; no workflow runs them.
- The switch does not save anything. It cannot be turned on while the address is empty.
- The app's share step still only writes a file: the owner or a person sends it to the library form. The notice is
  shown before the file is written.

## Not done, not tested

- Not run against a real GitHub repository, GitHub's attachments, or VirusTotal. No key was used. The robot's bundle was
  not rebuilt (its source did not change).
- The game form is not handled by the robot's workflow, nothing lists a game, and the weekly check is not scheduled.
- Testers cannot sign up yet; the tester switch does not store anything.
- The status "waiting for testers" has no sentence in the app yet, because no game is listed.
- The commercial-title list is short. Maintainers must extend it. The size limits are generous and not yet checked
  against real files.
- Warning signs (several refusals, one file from different accounts, a removed file coming back) are not computed yet.

## Pull request text (not opened, per the owner's rule)

What: policy and take-down page, main ruleset file, VirusTotal and partners notice in the app and the form, private record
rules, indie-game rules and form, an off indie-tester switch, a rehearsal script, and the owner's ten steps.
Tested: `test/library-policy.test.ts`, `test/indie-games.test.ts`, `test/library-rehearsal.test.ts`, the existing library
tests, the house tests, `tsc`, and the build.
Not tested: GitHub, VirusTotal, the real repository, a real handheld.

## If this breaks, look at

- The rehearsal: `node scripts/library-rehearsal.mjs`. The failing line says which step. Robot changes are built into
  `library/robot/check-share.mjs` with `node library/robot/build.mjs`.
- The notice text: `VIRUS_NOTICE` in `src/renderer/src/SaveShare.tsx`, and the form's malware line in
  `library/issue-template/share.yml`. They must say the same thing.
- The header checks: `checkIndieFile` in `src/core/indie-games.ts`. Game Boy uses the header checksum at 0x14D and
  Game Boy Advance uses the fixed value at 0xB2 and the complement at 0xBD.
