# 68: Screen effect per console

**What it does.** For NES, SNES, Game Boy and Mega Drive, the card can pick one RetroArch shader preset per console, or
"None". Only presets the handheld found in its own RetroArch shader folders are offered. The handheld lists them on
the card at each start. The choice goes into RetroArch's per-console override file, in each folder (64-bit and 32-bit)
that holds the preset. Undo and removal put the person's files back.

**Files.**
- `handheld/payload/boot.sh`, `handheld/app.sh` (`remove_all` removes `screen-effects.txt`): "Screen effects" section (`write_effect_list`, `effect_name_ok`, `shader_file_ok`,
  `shader_device_path_ok`), `effect.` lines in `load_settings`, `SHADER_CORES`, `apply_core_override`, `allowed_entry`.
- `data/handheld-settings.json` and `src/core/handheld-catalogue.ts`: the `effect` list (values come from the handheld).
- `src/core/handheld.ts`, `src/core/handheld-types.ts`: list parsing, `effect.` lines, the card-list check on save.
- `src/renderer/src/handheld/HandheldTab.tsx`, `EffectDrawing.tsx` (new), `handheld.css`: the "Screen effect" section.
- Tests: `test/handheld-effects*.test.ts` (fake root, 19 boot tests); `test/handheld-collections.test.ts` skips the new list.

**Decisions and why.**
- Choices go in `settings.conf` as `effect.<id>=<path>`, the route in `docs/decisions/002-settings-access.md`. The
  catalogue cannot list presets, so the desktop checks each name against the card's list when it saves.
- `screen-effects.txt` holds names only: path inside the shader folder, pass count the preset states ("?" if none),
  folders. Lightest first. Names with characters the app does not use are left out and counted.
- The kind drawing (scanlines, LCD grid, smoothing) is judged from the name only, and the text says so.
- Same four consoles as screen shape (#64).

**Not done or not tested.**
- Nothing ran on a real handheld. No preset is claimed at full speed; the list is ordered by pass count only.
- "Do it for me" is not built: no help-level module on the base yet. One line instead: "Not sure? Choose None."
- Preview (#84) is the existing "Save to card" step, as for screen shape.
- `HELPER_VERSION` is unchanged, as in #64 and #126. An installed helper keeps its old script until reinstalled.

**If this breaks, look at.** `write_effect_list` and `apply_core_override` in `boot.sh`; `parseEffectList` and
`saveSettings` in `src/core/handheld.ts`. A wrong effect shows in `roms/rk3326-studio/handheld-changes.txt`, and in the
journal `var/lib/rk3326-studio/changes.tsv` on the handheld.
**Done when.**

| Line | Status | Test |
|---|---|---|
| One console shows its choice, nowhere else | Met on a fake root. Not seen on a handheld. | "choosing one preset writes it for that console only" |
| "None" removes it | Met on a fake root | "None (no line) gives back an existing file byte for byte" |
| Test note: full speed on named hardware | Not met: needs a real device (#305) | none |
| Not on the card: greyed out, nothing written | Met. Greyed in the app; nothing written | "a preset that is gone" |
