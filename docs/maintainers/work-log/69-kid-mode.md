# 69 Menu lock and Kid mode

## What it does
Handheld tab, "Menu mode": Full, Kiosk or Kid, saved on the card and applied at the handheld's next start, before the menu opens. Kid counts the marked games first and is refused with none marked or an unreadable list.

## Files
- `data/handheld-settings.json`: entry `ui_mode` (UIMode, es_settings.cfg) in a new `ui` list.
- `src/core/handheld-catalogue.ts`: `UI_SETTINGS`, kept out of the emulator list.
- `src/core/kid-mode.ts`: counts `<kidgame>true</kidgame>` games whose file is on the card; the save rule.
- `src/main/handheld.ts`, `src/preload/handheld-api.ts`, `src/core/handheld-types.ts`, `src/renderer/src/handheld/*`, `src/renderer/src/Report.tsx`: count read, Kid refusal, the section, link to Games.
- `handheld/payload/boot.sh`: `apply_ui_mode`, safety net, `nlend` journal kind, undo.
- `docs/handheld-helper.md`: the hand-placed `menu-full-request` file. Tests: `test/kid-mode.test.ts`, `test/handheld-kid-boot.test.ts`.

## Decisions and why
- Full never adds a line: a missing UIMode line means Full. Kiosk and Kid add one when missing.
- The menu step runs before the menu and never needs Tools, which Kid can hide. Values keep their capitals.
- Safety net: 5 starts in Kid plus `menu-full-request` on the card turns Kid off. It stays off until the card's choice leaves Kid.
- A file with no final newline gets one from the append; it is journaled before the line, so undo restores the bytes exactly.

## Not done or not tested
- Not run on a handheld: unlock presses (one person reported they fail), Full with Tools hidden, and which menus Kiosk hides.
- The app cannot set `kidgame` yet (#57). The warning links to the Games tab and says so.
- Only marked games whose file exists are counted. Both games cards are counted; which one the menu reads is not checked.
- The handheld's own menu mode is not read; the screen shows the card's choice.
- Undo from History not tested. `src/core/help-level.ts` is not in the base (#348 not applied).
- A power cut while the start count is written can lose one count.

## If this breaks, look at…
- Wrong count or refusal: `countKidGames`, `kidSaveRefusal` in `src/core/kid-mode.ts`.
- Not applied at start: `apply_ui_mode` and the `ui_mode` table row in `handheld/payload/boot.sh`.
- Undo leaves a line or break: `key` and `nlend` in `undo_entry`. Safety net: `MENU_KID_LIMIT`.

## Done when (no pull request opened)
| Done when | Status | Test |
|---|---|---|
| Starts in the chosen mode | Fake root met; real device (#305) | "Kid: adds the line…", "Kiosk over a Full line…" |
| Full restores normal menus | Fake root met; real device (#305) | "Full after Kid…", "a choice taken off the card…" |
| Kid with no marked games warns first | Met; refusal tested, screen shot | "reports none marked as a refusal" |
| Missing or damaged settings: nothing written | Met on a fake root | "no settings file", "a damaged settings file…" |
