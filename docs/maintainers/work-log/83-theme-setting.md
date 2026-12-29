# 83: Dark and light theme

**What it does.** A small "Colours" choice at the bottom of the sidebar: System (the default), Light or Dark. The choice is saved in `theme.json` in the app's data folder, so it is still there after a restart. The app reads it before the window is made, so the first screen already uses it. System follows the computer, and changes while the app is open.

**Files.**
- `src/core/theme.ts`: the three choices, and reading a saved value (anything unknown becomes System).
- `src/main/theme.ts`: reads the saved choice before the window, sets `nativeTheme.themeSource`, saves a new choice (write to a temp file, then rename), and gives the window its page colour.
- `src/main/index.ts`: calls the above, and sets `backgroundColor` on the window so it doesn't flash.
- `src/preload/index.ts`: `studio.theme.get()` and `studio.theme.set()`.
- `src/renderer/src/ThemeChoice.tsx`: the control. Also sets `color-scheme` on the page for Light or Dark.
- `src/renderer/src/App.tsx`, `styles.css`: the control sits in the sidebar; `--control-line` is a new colour for control borders.
- `test/theme-contrast.test.ts`: reads every `light-dark()` pair from `styles.css` and checks contrast in both themes.
- `test/theme-choice.test.ts`: the saved-value reading.

**Decisions.**
- Saved as a small JSON file, like `move-settings.json`, not in the browser's localStorage, so the main process can read it before the window exists.
- Light and Dark also set `color-scheme` on the page. In a test run under a virtual display, Electron changed `nativeTheme` but the page's `prefers-color-scheme` stayed light, so the page colours would not have changed. Setting `color-scheme` makes them follow the choice either way.
- Contrast: text colours already passed. Button and select borders used `--line` (1.2:1), so they now use `--control-line` (light #7b7f87, dark #8b8f98). Hairline dividers keep `--line`. Focus rings use the accent colour, which passes.

**Not done or not tested.**
- Not tested on Windows or macOS. Only checked under Linux with Xvfb.
- Not tested: changing the system theme while the app is open (needs a real desktop).
- Not done: the colours in the game-tag and library export pages are not in the contrast test (the test reads `styles.css` only).
- Not done: warnings are still amber text with a left line, which is recognisable without colour alone, but no new check was added.
- A damaged `theme.json` silently becomes System. A failed save shows a message and keeps the old choice.

**If this breaks, look at.**
- Choice not kept after restart: `src/main/theme.ts` (`applySavedTheme`, the file path) and the file `theme.json` in the app's data folder.
- Page stays one colour while the choice says otherwise: `ThemeChoice.tsx` (`showScheme`) and `nativeTheme.themeSource` in `src/main/theme.ts`.
- A colour fails the contrast test: the pair named in the test title, in `src/renderer/src/styles.css`.
