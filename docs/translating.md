# Translating RetroMaxxed

Thank you for helping. The app's words are in five files in `data/locales/`:

| File | Language |
| --- | --- |
| `en.json` | English. The source. Change a word here first. |
| `es.json` | Español |
| `pt.json` | Português (Brazil) |
| `fr.json` | Français |
| `de.json` | Deutsch |

## What a line looks like

```json
"update.waitMinutes.one": "Try again in a minute.",
"update.waitMinutes.other": "Try again in {count} minutes.",
```

- The part before the colon is the **key**. Do not change it. Copy it exactly.
- The part after the colon is the **text**. Change only the text, and keep the quotes and the comma.
- Words in `{braces}` are filled in by the app: `{version}` becomes `2.1.0`, `{count}` becomes a number. Keep every
  `{name}` that English has, spelled the same. Do not add one that English does not have.
- Keys that end in `.one` and `.other` are plural forms. Translate both. The app picks one by the number, using the
  language's own rules. A language with more forms can add them; ask first.
- Keep the text about the same length as English. A German or French line may be a little longer; a line twice as long
  is flagged by the check.
- Each line is one whole sentence. Do not split a sentence into two keys.

## What to leave alone

- **Keys** (the part before the colon) and **`{braces}`**.
- **Names**: RetroMaxxed, Safe files, VirusTotal, GitHub, Ko-fi, and the look names (Olive Dot, Plum Dusk, Sun Plastic,
  Night Blue, High Contrast).
- **Paths, file names and commands** such as `Applications`, `settings.conf`, `help=auto`. Where a word is a folder
  name on the computer, keep the folder name the computer shows in that language, if you know it; if not, leave English.
- **The English-only keys** in `data/locales/english-only.json`. These are the words about erasing and writing a card,
  and the choice "How much it does". They stay English until a native speaker has checked them. Do not add them to
  your file; the check will stop you.

## Keep the words safe

Some lines tell the person that nothing is erased, changed or sent before they say yes. Translate them with care. If
a line says "Always asks", the translation must say that too. When in doubt, leave the English line and ask.

## How to check your file

From the project folder:

```sh
node scripts/check-locales.mjs
```

It prints each problem with its file and key, and exits with a message when something is wrong. A clean run prints
`Locale files: no problems.` The test suite runs the same check: `npx vitest run test/locales.test.ts`.

The problems it looks for:

- a key that is missing from your file (it shows English until you add it);
- a key that nobody uses (remove it, or ask);
- a file that is not valid JSON (check every comma and quote; a broken file loses all its words in that language);
- a `{placeholder}` that was lost or invented;
- a text much longer than English;
- only part of a screen translated (translate a whole screen, or none of it);
- a plural form missing.

## Checked by a native speaker

Settings marks every language but English with "Not checked by a native speaker yet". That mark goes only when a
native speaker has read the whole file and says it is right. To send a checked file, open a pull request that says who
checked it and which language, and remove nothing else.

## Two things the app does for you

- Numbers, sizes and dates use the language's own format from the computer's Intl support. You do not translate them.
- The app does not translate itself: if a word is missing, you see English, not a blank.
