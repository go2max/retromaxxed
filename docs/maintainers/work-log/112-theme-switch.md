# 112: Switch the handheld's theme

**What it does.** In the Tools tab, under Themes, each theme on the card can be picked with "Use on handheld". The choice is one `theme=<name>` line in `rk3326-studio/settings.conf`. At the next start, the start-up script sets the menu's `ThemeSet` to it, after checking the folder and its `theme.xml` are on the card and readable. "Use the menu's own theme" removes the line, and the original `ThemeSet` line goes back from the journal, exactly as it was.

**Handheld app states.** The page reads the app's state with `readHandheld(..., { refreshThemes: false })`. Not installed: no "Use on handheld" buttons; one line asks to add the app (Yes, add it / See it on GitHub / Not now). Waiting or outdated: a choice is saved, and the page says the app has to be opened or updated on the handheld first. Only "ready" says the choice applies at the next start. A choice is refused while the app is not installed.

**Which files.**
- `src/core/handheld.ts`: the `theme=` line (read, written, kept when other settings are saved), `saveTheme`, `chosenTheme`.
- `src/core/theme-video.ts`: `themeReady` (a real folder, a real readable `theme.xml`).
- `src/main/tools/theme-video.ts`: `useTheme`, `useMenuTheme`, `addHandheld` (the same install as the Handheld page). A theme that is the chosen one cannot be set aside.
- `src/renderer/src/tools/theme-video/tool.tsx`: the buttons and the one-line messages.
- `handheld/payload/boot.sh`: `theme=` is read, and `apply_theme` runs before the menu's theme is read.

**Decisions.**
- Not a table entry in `data/handheld-settings.json`. The table has fixed values; the themes on a card are not known when the app is built.
- The card names only a folder name (letters, digits, `_ . -` and spaces; no leading dot, no slash). The script checks the same shape.
- A theme that is gone, or has no readable `theme.xml`, at start: the menu's own theme is put back. The note goes to `handheld-changes.txt`.
- Undo uses the same journal as the other ThemeSet-style settings. Like the screensaver setting, it goes back without checking the handheld's own edits.

**Not done or not tested.**
- Not checked on a real handheld: that the menu shows the new theme after a restart. Listed on #305.
- Not looked at on screen (no display here).
- The four app states and the chosen-theme refusal are tested in `test/theme-tool.test.ts`.

**If this breaks, look at.** `apply_theme` and `load_settings` in `handheld/payload/boot.sh`; `saveTheme` and `parseFull` in `src/core/handheld.ts`; the `theme=` line in the card's `settings.conf`.
