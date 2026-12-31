# Issue 341: opening the shared library (built here, waiting for the owner)

## What it does

Makes everything around the public library ready, so opening it takes minutes for the owner. The repository itself is
not created here.

- `library/POLICY.md`: policy and take-down page (private route, 12-month record, the one switch).
- `library/ruleset.json` and "Protecting main" in `library/README.md`: the main-branch settings, exactly.
- The VirusTotal and partners sentence: `VIRUS_NOTICE` in `SaveShare.tsx` (also on the library page), and the form line.
- `library/robot/src/records.ts`: the private record, only account, name, checksum, day, result, reason; 365 days.
- #302 rules, pure with tests: `src/core/indie-games.ts` (game form checks, file header checks, commercial titles,
  owner check, tester rules, reminders, weekly check). Form: `library/issue-template/game.yml`.
- Indie tester switch on the library page: off and disabled while `src/core/library-address.ts` is empty.
- `scripts/library-rehearsal.mjs`: 21 steps with made-up files and fake answers; exit 1 on a fault.
- `docs/maintainers/open-the-library.md`: the owner's ten steps.

## Decisions

- The record goes to a private repository the owner makes; the robot's workflow does not write it yet.
- The ruleset file has no bypass actor; the owner adds the GitHub Actions bypass in the page.
- Indie games are not wired into the robot's run; the switch saves nothing.

## Not done, not tested

- No real GitHub repository, attachments or VirusTotal; no key used. Robot bundle not rebuilt (its source did not change).
- No game is listed; the weekly check is not scheduled; no testers can sign up; no "waiting for testers" sentence yet.
- Commercial-title list is short; size limits not checked against real files; warning signs not computed.

## Pull request text (not opened, per the owner's rule)

What: policy, ruleset file, VirusTotal notice, private record rules, indie-game rules and form, off tester switch,
rehearsal, owner steps. Tested: policy, indie-games and rehearsal tests, existing library and house tests, tsc, build.
Not tested: GitHub, VirusTotal, a real repository, a handheld.

## If this breaks, look at

- `node scripts/library-rehearsal.mjs`: the failing line names the step.
- `VIRUS_NOTICE` and the form's malware line: they must say the same thing.
- `checkIndieFile` in `src/core/indie-games.ts`: header offsets 0x14D (Game Boy), 0xB2 and 0xBD (Game Boy Advance).
