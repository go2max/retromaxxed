# 66. Auto-save and auto-load in RetroArch

## What it does
Adds three settings to the Emulator settings on the Handheld tab, under "Saving":
- **Save on quit** (`savestate_auto_save`): keeps a copy of the moment you quit.
- **Start at the saved moment** (`savestate_auto_load`): starts a game from that copy.
- **Write in-game saves to the card** (`autosave_interval`): off, every minute, every 5 minutes, or every 10 minutes.

The existing four settings are now under a "Playing" heading. Headings are small text, not new boxes.

## Files
- `data/handheld-settings.json`: the three entries, and the group name on the four old ones.
- `src/renderer/src/handheld/HandheldTab.tsx`: a small heading when the group changes.
- `test/handheld-settings.test.ts`: list order, groups, one-sentence help, boot script table, apply/change/remove, missing key.
- This note.

## Decisions
- Catalogue entries only, through the #126 route. No new code path for the boot script.
- Per-system overrides from the issue are not built. The brief asked for catalogue entries; an override needs a separate design.
- Preview (#84) is not built here; it is a dependency in the issue.
- Help texts are one sentence each and say the three things the issue asks for: not a replacement for saving in the game, loading can bring back an older moment, a short interval writes more often.
- Interval values are 0, 60, 300 and 600 seconds. The issue gave no list.

## Sources
- RetroArch's own default config, `retroarch.cfg`, in its master branch: https://raw.githubusercontent.com/libretro/RetroArch/master/retroarch.cfg
  - `savestate_auto_save` (default off), `savestate_auto_load` (default on): lines 6-11.
  - `autosave_interval` in seconds; "A value of 0 disables autosave": lines 1060-1063.
- Checked the keys by reading that file. Not checked on a running RetroArch.

## Not done or not tested
- Not tried on a handheld. Whether RetroArch picks up the change at next start is unproven (same as #126).
- `savestate_auto_save` and `autosave_interval` are commented out in RetroArch's default file. A card whose RetroArch has never written its config will not have these lines, so the handheld script will leave them alone and write a note. This is by design (a missing key is never added), but it means the setting may do nothing until RetroArch has saved its config once.
- The 640px check reported content 755px wide. Not isolated; may be the shared Handheld layout or the Electron window size.
- Keyboard-only use was not checked by hand.

## If this breaks, look at
- The note in `handheld-changes.txt` on the card: it names the key that was missing.
- `handheld/payload/boot.sh`, the missing-key check near line 626.
- The catalogue check `catalogueProblems` in `src/core/handheld-catalogue.ts`.
