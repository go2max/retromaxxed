# 61: Speed presets on the Handheld tab

**What it does.** The Handheld tab has two speed presets for the PSP, N64 and Dreamcast settings: "Smoother games" and "Fastest". Pressing "Show" lists each choice now and in the preset, with a tick for each. "Fill in these choices" only changes what is on the screen. Nothing is written until the person presses Save to card. "Put back what I had" returns the choices from before the fill-in until they save.

**Files.**
- `data/handheld-presets.json`: the two presets. Each value has a reason and a source link.
- `src/core/handheld-presets.ts`: reads the file, checks it against the settings catalogue, builds the rows, and applies the ticked ones.
- `src/renderer/src/handheld/SpeedPresets.tsx`: the section on the Handheld tab.
- `src/renderer/src/handheld/HandheldTab.tsx` (one line added), `handheld.css` (styles at the end).
- `test/handheld-presets.test.ts`: 12 tests.

**Decisions.**
- A preset only uses the existing settings in `data/handheld-settings.json`. Nothing new is written to the card, so `boot.sh` is unchanged.
- Sources are the projects' own default values and help text in their source code, and dArkOS's shipped default files. The PPSSPP settings web page would not open here, so it is not cited.
- RetroArch settings (rewind, run-ahead, screen effects) are not in the presets. I did not open a RetroArch source or doc that states their cost, so I left them out.
- "Smoother games" changes only two PSP choices, both with small losses. Dreamcast is left out: dArkOS already skips the most frames, so "Normal" would be slower. Sources are in the data file, not on the screen: the window can't open web pages. "Fastest" lists what looks worse on each choice.
- No frame rates are promised. The screen says the presets are not measured on a handheld yet.

**Core per console (issue part 2): not built.**
- dArkOS keeps the choice in `~/.emulationstation/es_settings.cfg` as `<system>.emulator` and `<system>.core` lines (EmulationStation `es-app/src/guis/GuiMenu.cpp`, lines 1510-1511). The allowed cores come from `es_systems.cfg` (`es-app/src/SystemData.cpp`, lines 266-285).
- Why not built: the key name depends on each system (about 40 systems), so the catalogue's fixed ids cannot hold it. The allowed cores are on the Linux partition, which this app cannot read yet (see #126). Without that, it could not offer only cores that exist on the card.

**Not done or tested.**
- Not run on a handheld. The 10,000-game case does not apply: nothing here lists games.
- The Save path is unchanged and is tested by the existing handheld tests (189 pass).

**If this breaks, look at.**
- `presetProblems` in `src/core/handheld-presets.ts`: it stops the app when a preset names a setting or value that is not in the catalogue.
- `SpeedPresets.tsx`: the "before" snapshot for Put back. It is cleared when the draft is no longer changed.
