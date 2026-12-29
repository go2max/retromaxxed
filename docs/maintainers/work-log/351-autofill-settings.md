# 351: Fill in the Wi-Fi network name (part of #351)

## What it does
In "Do it for me", the Wi-Fi for the handheld screen fills in the network name this computer is on now. It says where the name came from, and the person can change it. The password is always typed. In "Let me decide" nothing is filled in, and the button "Use this computer's network name" is shown as before.

## Files
- `src/core/wifi-fill.ts`: the rule. A name is filled in only when the computer reports one clean line. Otherwise nothing is filled in.
- `src/renderer/src/tools/wifi-file/tool.tsx`: fills the name once per card, only while the person has typed nothing. A new card clears the name and what was filled in.
- `test/wifi-fill.test.ts`: fill, can't tell, typed value kept, no name in the reason text, and a wrong name refused by the existing check.
- `docs/maintainers/filling-in.md`: the field row for this screen.

## Decisions
- The password is never filled in, not even from kept networks. Reading a stored password is always asked, so this stays typed (see #344).
- The fill uses the existing `currentNetwork()` reader. No new system command was added.
- The rest of #351 (clock and time zone, volume, brightness, sleep, PortMaster, SSH, presets) is not built here.

## Not done or not tested
- Not tested on a real Wi-Fi card. The app was run on the sample card with a fake `iwgetid` (prints a fake name) on the PATH, and with none.
- Screenshots checked: auto and technical, light and dark, at 640 and 1080.
- The "another card resets it" rule is in the screen code only. No test runs the screen.
- The question page for "Do it for me" was not in this branch's app; the answer was written to `help-level.json` for the run.

## If this breaks, look at
- The name is not filled in: `networkNameFill` in `src/core/wifi-fill.ts`, and the `network` action in `src/main/tools/wifi-file.ts`.
- The name is filled in when it should not be: the effect in `tool.tsx` that depends on `[driveId, level]`.
- A typed name is overwritten: `fillIfUntyped` in `src/core/help-level.ts`.
