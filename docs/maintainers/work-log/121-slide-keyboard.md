# 121: Hold-to-slide keyboard

## What it does
Checks and records the hold-to-repeat behaviour for our own handheld screens. The d-pad keys in the app's key file
were already set to repeat when held (`up = repeat`, and the same for down, left and right). This change adds a test
that keeps that true, and that A, B and Start do not repeat.

## Files
- `test/handheld-script.test.ts`: one new test next to the key-file test.
- `docs/maintainers/work-log/121-slide-keyboard.md`: this note.

## Decisions and why
- The on-screen keyboard in the issue lives in EmulationStation (C++). We cannot change it here, so #121 is not done.
- Our app has no on-screen keyboard grid. Wi-Fi typing is #31, which is excluded. A new keyboard made from dialog
  menus was not built: it would be a large new screen and could not be checked on a real handheld.
- No change to the repeat timing. Repeat comes from gptokeyb, which is a binary we do not have in this repo, so we
  cannot see its delay or whether it speeds up. Nothing was guessed at.

## Not done or not tested
- Not tested on a real handheld. The delay, the speed and the "stops on release" behaviour were not measured.
- Holding a direction for a full row on a real keyboard screen was not checked (there is no such screen here).
- The ES keyboard change (`GuiTextEditPopupKeyboard.cpp`, `ComponentGrid::input`) was not touched.

## If this breaks, look at
- `handheld/app.sh`, function `write_key_file`: the `= repeat` lines for the d-pad.
- `test/handheld-script.test.ts`, the test "a held d-pad direction repeats".
