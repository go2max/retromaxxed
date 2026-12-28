# 109: Menu sound effects

## What it does
Tools tab, "Menu sounds". Lists each theme in `themes/` on the games partition and the sounds it names
(`<sound>` elements and a list's `scrollSound`). Play, replace with your own .wav, silence, or restore.

## Files
- `src/core/theme-sounds.ts`: reads the theme XML and finds the sounds; checks a .wav header; makes the silent .wav; lists and plays.
- `src/main/tools/theme-sounds.ts`: the actions. Keeps the last list and the pending replacements by number and id.
- `src/renderer/src/tools/theme-sounds/tool.tsx` and `tool.css`: the screen.
- `src/core/changes.ts`: `.wav` files under `themes/` may now go through the edit change (only these).
- `src/core/ledger.ts`: a `replace-sound` action name for the repair ledger.
- `test/theme-sounds.test.ts`: finding, path rules, .wav checks, play, replace and undo.

## Decisions and why
- Replacement reuses the edit change in changes.ts. It already keeps the original bytes in the card's
  archive and puts them back on undo. The original is also kept once under `.rk3326-studio/originals/`.
- Only plain PCM .wav (8 or 16 bit, mono or stereo, 8 to 48 kHz, at most 2 MB) is accepted. The theme
  documentation says only .wav is supported; it does not list sample formats. The header check is our
  guess at what the handheld plays.
- No conversion between formats. A .mp3 or .ogg sound (as in "menu open" in the sample theme) is listed
  as "not .wav" and left alone.
- Paths are worked out from the XML file's folder, or from the theme folder. Anything that leaves the
  theme folder, or uses a setting such as `${hidden}`, is shown as "couldn't be worked out" and not touched.
- Themes are listed, not "the active theme". The handheld's chosen theme is not read here.

## Not done or not tested
- Not tried on a real handheld: no sound is heard here. "Done when" line 1 is not met.
- Not checked against real popular themes. The sample theme in the test and screenshot is made up.
- Sound kind comes from the element name only: "most likely", not sure.
- The Restore button undoes this tool's own replacements only, newest first. It does not restore
  sounds that were changed some other way.
- No test for the main tool's action wiring; the core functions are tested.

## If this breaks, look at
- Nothing listed or wrong names: `analyseSounds` and `collect` in `src/core/theme-sounds.ts`.
- "Doesn't look like a .wav": `checkWav` in the same file.
- Replacement refused as "other": `isEditablePath` in `src/core/changes.ts`.
- Restore leaves files: the History entries whose title starts "Replace theme sound:".
