# 302: Indie games through the robot

**What it does.** A developer's game goes through the same robot as saves. The form is checked step by step, and each
refusal says why in a fixed sentence. The library keeps its own copy, named by its SHA-256, and lists it as "waiting".
Testers mark it: one mark per account, the maker's never counted. It becomes "tested" with two "works" and no open
"problem". A problem puts it back to waiting. The maker can take it down. A weekly check marks a game "source-gone"
after its source has been missing for two weeks, and the state goes back when the source returns.

**Files.** `library/robot/src/games.ts` (new), `library/robot/src/main.ts` (intake, publish, marks, take-down, weekly), `library/robot/src/check.ts` (new reasons),
`library/robot/check-share.mjs` (rebuilt), `library/workflows/marks.yml` (new), `share.yml` and `weekly.yml`,
`library/issue-template/mark.yml`, `takedown.yml`, `library/docs/testers.md` (new), `library/state/*`,
`scripts/prepare-library.mjs`, `scripts/library-rehearsal.mjs`, `docs/maintainers/open-the-library.md`, `test/library-games.test.ts` (new).

**Decisions.**
- Games use the existing prepare, VirusTotal and finish steps, so the key stays in one step.
- Game marks, the maker's login and the state live in `index.json` (agreed form). Marks by account are in
  `state/marks.json`, keyed by lower-case login, so a second mark replaces the first.
- A take-down is by the maker only, and the file goes. Its checksum stays on `removed.json` under `games`.
- The source check asks GitHub without a key: 404 is missing; any other answer changes nothing.
- Refused game files go to the private record, as saves do; a test checks nothing private reaches the public folder.

**Not done or not tested.**
- Maintainer's "collaborator" check: only the owner account of the source repository counts. An organisation's
  repository or a co-maintainer is refused until a person looks; there is no key-based lookup.
- "Known commercial game" uses `state/blocked.json`, which is empty. Maintainers must fill it by hand.
- No name-closeness or "many new accounts" warnings, no 12h/48h reminders. A new version is a new item; the old one stays.
- Nothing ran on GitHub: the workflows are checked by text tests only.

**Done when (issue 302).**
| Line | Met? | Test |
|---|---|---|
| Sample game form to listing | Met in the robot (no app) | rehearsal "a game goes through the form…" |
| Changed file, missing licence, commercial, demo, copy | Met, except demo text | rehearsal refusal steps |
| Weekly check finds removed source | Met | rehearsal "source missing for two weeks" |
| Developer can remove the game | Met | rehearsal "take-down by the maker" |

**If this breaks, look at** `library/robot/src/games.ts` (`gameState`, `sourceStep`, `parseGameForm`), then
`library/robot/src/main.ts` (`prepareGame`, `publishGame`, `marks`, `takedown`, `weekly`).
