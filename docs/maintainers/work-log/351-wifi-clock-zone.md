# 351: "Let me decide" shows the suggested Wi-Fi name, clock and time zone

## What it does
- Wi-Fi name (tools/wifi-file): this computer's current network name is filled in in both ways, once per card, while the person has typed nothing. The "Use this computer's network name" button shows in both ways. The password is always typed.
- Handheld clock and time zone (handheld/HandheldTab.tsx): both are suggested in both ways, with their reason. Nothing is written to the card until Save, as before.
- The field list in docs/maintainers/filling-in.md says "both ways" for these rows.

## Files
- src/renderer/src/tools/wifi-file/tool.tsx
- src/renderer/src/handheld/HandheldTab.tsx (only the two fill conditions)
- docs/maintainers/filling-in.md

## Decisions
- The gate is "answered" (`level !== null`), not "Do it for me". A question that is not answered still fills nothing, so the #348 gate is unchanged.

## Not done
- Joining a real network: on #305.
- Reading the computer's saved Wi-Fi password (#344): needs the owner's yes; not built.
- SSH address check by itself, PortMaster version and Downloads file, and the tested presets "one package" for each console: not checked in this pass.
- Real handheld check: not run.

## Tested
- tsc --noEmit: passes.
- test/autofill-handheld, clock-fill, handheld-clock, handheld-effects, handheld-settings, wifi-file, wifi-fill, wifi-main-refuses, known-networks, help-gate, filling-in-fields: 117 pass.

## If this breaks, look at
- The fill conditions in tools/wifi-file/tool.tsx (the network effect) and handheld/HandheldTab.tsx (canFill, canFillClock).
