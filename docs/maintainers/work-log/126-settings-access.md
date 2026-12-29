# Work log: settings access (#126)

**What it does.** The desktop app can choose emulator settings (RetroArch rewind, run-ahead, screen effects, fast-forward speed). It writes `set.<id>=<value>` lines into the card's `settings.conf`. The handheld's start-up script applies them and puts the originals back when a choice is taken away or the app is removed.

**Files.**
- `data/handheld-settings.json`: the catalogue (the only list of what can be changed).
- `src/core/handheld-catalogue.ts`: loads and checks the catalogue.
- `src/core/handheld.ts`: `parseFull`, `formatSettings`, `saveSettings` (new choices argument), `handheldTable`.
- `src/core/handheld-types.ts`: `choices` on the status.
- `handheld/payload/boot.sh`: `apply_emulator_settings`, `handheld_ours`, `journal_group`, `journal_old`, and the undo check for `handheld:` entries.
- `src/main/handheld.ts`, `src/preload/handheld-api.ts`: the save call takes the choices.
- `src/renderer/src/handheld/useHandheld.ts`, `HandheldTab.tsx`: the "Emulator settings" section.
- `test/handheld-settings.test.ts`: catalogue, settings lines, and the boot script on a fake root.
- `docs/decisions/002-settings-access.md`: why this route.

**Decisions and why.**
- The card names only ids and values from the catalogue. The boot table is generated when the app is built, so the card never has a file or key of its own.
- `retroarch` means both RetroArch folders. One entry therefore covers both, and the file list stays short.
- A setting is left alone when the person changed it after the app set it. Removal does the same check.
- A missing key is never added. A note goes to `handheld-changes.txt` on the card.
- Choices are kept in `settings.conf` with the lines this version does not know, so an older or newer version does not lose them.

**Not done or not tested.**
- Not run on a real handheld. Tests use fake files shaped like RetroArch configs.
- ES (`es`) style entries are supported in the script but no catalogue entry uses them yet, so that path is untested.
- If a person sets a value back to its original after the app set it, the next start cannot tell that from a run that stopped before the change, and sets it again. Other changed values are left alone.
- `pgrep` is used to detect RetroArch. If the handheld has no `pgrep`, the check says "not running".

**If this breaks, look at.**
- `apply_emulator_settings` and `handheld_ours` in `handheld/payload/boot.sh`.
- The `handheld:` lines in `/var/lib/rk3326-studio/changes.tsv` on the handheld. They hold the id, file, key, style and original value.
- `roms/rk3326-studio/handheld-changes.txt` on the card, which says what was not done and why.

**Desk check.** Decision 002 now matches the code, with a table of affected issues (route and code place for each). New `test/decision-links.test.ts` fails when a `docs/decisions/...` path named in code or docs is missing.

**Done when (desk part).** Decision merged: met on branch. Issues link to it: met in the document, issues not edited. Real-card results and one read/change/restore: not met, need a handheld. What a person must do on a card: install the app, save "Screen effects" or "Save on quit", start the handheld, check the RetroArch line and `handheld-changes.txt`, remove the app, check the original line is back.

**Not tested here:** nothing on a handheld.
