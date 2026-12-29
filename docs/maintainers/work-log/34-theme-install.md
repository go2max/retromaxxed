# 34: Add a theme from this computer

**What it does.** On Tools > Themes and video previews, you pick a theme zip or folder on this computer. The app
checks it, shows what it would add, and copies it to `themes/<name>/` on the card as one change. History can undo
exactly those files. It downloads nothing and recommends nothing. The curated, licence-checked list from the issue is
not built.

**Files.**
- `src/core/theme-install.ts`: reads a zip or folder in full, decides (refusals, one theme, name), plans and copies.
- `src/core/theme-name.ts`: `isThemeName`, moved from `handheld.ts` (which re-exports it) so `changes.ts` can use it.
- `src/core/changes.ts`: `applyThemeFiles` and `themeRefusal`. Only the theme path may write inside `themes/`.
  Unpack records accept a theme folder and its files. Every other check is unchanged.
- `src/main/tools/theme-video.ts`: four actions (choose zip, choose folder, preview, install).
- `src/renderer/src/tools/theme-video/tool.tsx` and `tool.css`: the add-a-theme section. `test/theme-install.test.ts`.

**Decisions.**
- Zips use the game-unpack streaming (`openOffers`): a wrong size or CRC stops the copy.
- One change holds at most 1,000 files, the limit the history records already use. The brief said 10,000. Themes with
  1,001 to 10,000 files are refused with that reason. Raising it means changing the history records' limit. Not done here.
- The card must have finished its first start (`isReadyForGames`). Tests inject the answer.
- A theme with the same name (any letter case) is refused. Nothing is overwritten.
- Programs and scripts are refused by extension and first bytes, and the file is named. "Most likely" is used only
  for things read in theme.xml (not well-formed, no `<theme>`, a missing `<include>`).

**Tested.** `test/theme-install.test.ts` (40 pass): each refusal, GitHub-shaped zip, zip bomb, full card, card
pulled, cancel halfway, undo to the same files, same name. A break test (link refusal off) failed two tests. Related
suites pass. Real app under xvfb: light 1080, dark 640.

**Not done or not tested.** Not on a real handheld: whether the theme shows under Start, UI Settings, Theme (#305).
Not run on Windows. Not built: the curated list and theme previews.

**If this breaks, look at.** `inspectEntries` and `copyTheme` in `src/core/theme-install.ts`; `themeRefusal` and
`applyThemeFiles` in `src/core/changes.ts`; `installThemeFiles` in `src/main/tools/theme-video.ts`.

**Done when.** Shows under Start > UI Settings > Theme: needs a real device (#305). Extra outer folder installs: met
(test). Undo removes exactly the added files: met (test). Broken archive or full card leaves nothing: met (tests).
