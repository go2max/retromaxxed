# Adding a community tool

The **Community tools** list (`data/community-tools.json`) holds only tools that we have checked ourselves. A tool
gets onto it through one pull request, and only one tool goes in each pull request. Nothing else is accepted into the list.

## What the pull request adds

One entry in `data/community-tools.json`, with every field filled in:

- `id`, `name`, `what`: a short id, the name, and one plain sentence.
- `author`, `licence`, `source`: who wrote it, its licence, and the page it comes from (https).
- `version`: a fixed number such as `1.2.3`. Never a range or a word such as "latest".
- `download`: the raw file on GitHub at one commit (a 40-character commit id in the address). A branch name is refused,
  because a branch can change after review.
- `bytes` and `sha256`: the size and SHA-256 of that exact download. Compute them from the download, not from a page.
- `systems`: `arkos` and/or `darkos`. Only what you have looked at.
- `files`: the one file name it puts in the tools folder.
- `changes` and `removal`: what it changes beyond that file, and how to remove it. If it changes anything outside the
  tools folder, say so, and say how to undo it by hand.
- `checks`: who checked it, the day, and what was looked at.
- `realHandheld`: `not-tried` until someone has run it on a real handheld and says so in the pull request.

Run `npx vitest run test/community-tools.test.ts test/community-install.test.ts` before you open the pull request.

## What we check before merging

1. **The licence** is one that lets us list the file. Write it down. Refuse a file with no licence.
2. **The download** is the file the author published. Download it once, compute the size and SHA-256, and say where it came from.
3. **The whole script is read**, not skimmed. Every text file in a zip. Say in the pull request what it does, step by step.
4. **Refuse scripts that download more code** or that run something from the internet at install time. Refuse
   scripts that change system files, apt sources, or drivers, unless the change is the whole point and is written out.
5. **Refuse anything that needs a password, a key or an account**, and anything that asks for personal data.
6. **Systems**: list only systems the script was read for. When in doubt, list one system only.
7. **Removal**: the removal text must be possible with the steps given. Check that the file is the only thing the tool puts in the folder.
8. **Real handheld**: say `not-tried` unless it was run on a real handheld. Say which handheld and which system in the pull request.
9. **Tests pass**: the list check, the install tests, and the house tests (`npm test`, or the files named in `test/`).

A tool that depends on a download from a second place, a branch, or a release page that can change is refused.
Prefer rejecting over guessing.

## What the app does with an entry

- Shows every field before anything is copied.
- Downloads only after **Check the download** is pressed, and refuses a download whose size or SHA-256 differs.
- Shows the full text (and every text file of a zip) before **Yes, copy it to the card**.
- Copies one file into `tools/` of the games card, through the change engine, so **History** can undo it.
- Offers an update only for a newer listed version, and removes only the file the app added, and only while it is unchanged.

## Known limits

- The app can't yet read ArkOS or dArkOS from a card, so it always asks the person to confirm the system.
- Review can't catch everything. A script that changes things later, when run, is not undone by removing its file.
