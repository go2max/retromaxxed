# Open the library: the owner's steps

These six steps are the same list that `scripts/prepare-library.mjs` writes into `OWNER-STEPS.md` in the ready folder. If one changes, change both (a test checks that they match).

1. Create the public repository `retromaxxed-library` (no README). Upload everything in the ready folder to its top level; the workflows and forms are already in their folders.
2. Create the private repository `retromaxxed-library-records` (no README). Make a token that can write only to it, and save it as the repository secret `RECORDS_TOKEN`.
3. Create the labels in `labels.json` (Issues, Labels, New label): `library-share`, `library-game`, `library-mark`, `library-takedown` and `check-later`.
4. Settings, Rules, Rulesets: follow `ruleset.json`, and add only the GitHub Actions app to the bypass list.
5. Get a free VirusTotal key and save it as the repository secret `VIRUSTOTAL_API_KEY`. Never paste it into an issue, a file, a commit or a chat.
6. Keep `"publishing": false` in `config.json` until one real save and one real game have gone through the robot; then set it to `true`. To stop everything, set it back to `false`.

## Where things are

- `scripts/prepare-library.mjs <new-folder>` makes the ready folder. It never contacts GitHub or VirusTotal and never writes a key.
- `scripts/library-rehearsal.mjs` plays the whole path on this computer with made-up files: a save, a game to tested, a problem mark, source gone and back, take-down, and each refusal.
- Testers' rules: `library/docs/testers.md`. The file format: `library/docs/library-format.md`. The policy: `library/POLICY.md`.
