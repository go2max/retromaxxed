# Colour themes: five "More looks" (#371)

## What it does
Under **Colours** there are still System, Light and Dark. Below them, **More looks** lists five colour sets, each with a small picture drawn in its own colours: Olive Dot, Plum Dusk, Sun Plastic, Night Blue and High Contrast. The choice is saved on this computer and is on the page before the first paint. An unknown saved name becomes System.

## Files
- `src/core/looks.ts`: the five looks as data (name, one-line words, light or dark base, every colour). Electron-free.
- `src/core/theme.ts`: accepts the look ids as choices; anything else is System.
- `src/main/theme.ts`: native base and window colour follow the look; `theme:initial` answers the preload at start.
- `src/preload/index.ts`: reads the saved look before the page is drawn, puts it in place with `webFrame.insertCSS`, and removes that rule once the page sets the same colours itself.
- `src/renderer/src/ThemeChoice.tsx`, `main.tsx`: the picker, and `showTheme()` which sets the look's colours on the page.
- `src/renderer/src/styles.css`: the new colour names (`--hairline`, `--backdrop`, `--tag-*`), the picker styles, and the rule that makes hint text readable in the looks.
- Colours written into the tool styles now use the variables (`tools/*`, `library-page.css`, `format/FormatCardScreen.tsx`).
- `test/theme-contrast.test.ts`: contrast for every text, control and tag pair, in System and in every look; red-green separation for the looks; no colour written outside the variables.
- `test/looks.test.ts`: names, words, every colour set, the ids accepted or refused.
- `data/help/colour-looks.json`: a Help word, "Colours (the app's look)".
- `docs/guide/theme-change.md`: one line on More looks.

## Decisions and why
- Flat colours only. The looks are one list of hex values; no gradients, textures or fonts.
- A look sets every colour name, so none comes from the System colours. A test fails if one is missing.
- Light and dark bases are for the native controls (scroll bars, menus), through `nativeTheme`.
- Descriptions are read by screen readers and shown as a tip, so the side list stays short.
- Sun Plastic has a blue-green accent. A red one was tried first, but its harmless main buttons looked like the erase button. Red means care everywhere in the app.

## Checked
- `npx tsc --noEmit`, `npm run build`, and the tests: theme, looks, help, guide, all green.
- Spoiling one colour (Plum Dusk text set to its background) made 4 contrast tests fail. Restored, all pass.
- Pictures of seven pages and two 640 pages in all eight themes, plus `sheet.png` (every theme's overview).
- System, Light and Dark: the main areas of those pages are pixel-identical to the build before the change. Only the side panel changed, by the new More looks list.
- After a restart the saved look is on the page at start (read back in the window). The paint timing itself was not filmed.

## Not done or not tested
- Hairlines in four tool screens used an undefined colour. They now use `--hairline`: in Dark they are dark lines, not light grey. Not in the pictures.
- Grey bars (`segment grey-*`) are not in the contrast check: they are decoration beside the text.
- Colour blindness is simulated (two kinds), not checked with people.

## If this breaks, look at
`showTheme()` in `ThemeChoice.tsx`, the first-paint rule in `src/preload/index.ts`, and `readThemeChoice` in `src/core/theme.ts`. A colour that is too faint shows in `test/theme-contrast.test.ts` with its name and ratio.
