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

## Later pieces (same branch)
- Time zone on the Handheld page: in "Do it for me", a card with no zone gets this computer's zone, with the reason. Nothing is written until Save. The zone is not checked against a real computer zone in the sandbox (it reads UTC there, so nothing is filled in).
- Clock: "Do it for me" sets it on with the reason; a card set to off stays off; written only with Save.
- PortMaster: if the official Install.Full.PortMaster.sh is in Downloads (the app's downloads folder; on this Linux sandbox that is HOME), the next step offers it. Nothing is installed without a yes.
- Volume: shows the card's own value; nothing suggested. Brightness and sleep are not in the app's settings, so they are not filled in.
- Speed presets: none is suggested, and the page says why.
- SSH: plain words on what it is for, and that it stays off unless turned on.
- PortMaster: read-only panel on the install screen: found or not, version, what is missing, next step (only when the check gives one). The "file found in Downloads" step is not wired.
- Tests: card reset (`shouldResetFill`), and the main process refusing wrong Wi-Fi values (`test/wifi-main-refuses.test.ts`).

## Done when (issue #351)
| Line | Status |
|---|---|
| Wi-Fi joins with at most one typed thing (the password) | met in the app; joining itself needs a real handheld |
| Every field on these pages is in docs/maintainers/filling-in.md | met for the inputs on these pages |
| "Let me decide" shows every choice | met for Wi-Fi and the zone |
| Tests: can tell, can't tell, wrong source, typed value kept | met for Wi-Fi name; zone and PortMaster have rule tests only |
| Clock and time zone from this computer | met: clock on by default with reason; zone met (not seen filled in the sandbox) |
| Volume, brightness, sleep | volume shown; nothing suggested; brightness and sleep not known |
| Presets: suggestion and reason | met: none suggested, with the reason |
| PortMaster: found, version, missing, next step | met: Downloads installer offered; the card check reads found or not |
| SSH stays off, plain words | met |
