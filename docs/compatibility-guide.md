# The Game Compatibility Guide

The guide says how well a game ran on an RK3326 handheld, and which settings helped. The app's **How well do my games run?** screen shows it next to the games on your card.

The results are kept in the `data/compatibility/` folder. There is one file for each console, such as `n64.json`. Each file holds a list of results.

## What the ratings mean

| Rating | What it means |
|---|---|
| **Full speed** | The game runs at full speed. Picture and sound keep up, with no slowdown you would notice. |
| **Playable** | The game can be played all the way through, but with slowdown, glitches or sound problems you notice. |
| **Poor** | The game runs very slowly or breaks often. It is hard to play, even if it can be finished. |
| **Does not start** | The game does not start, or it closes before the first screen. |

On the screen, a game with no result says **Not tested yet**. A result whose name is the game's name is shown as it is. A result found only by a similar name says **Probably this game**, because two files can share a name without being the same game.

## Add a result in a few steps

You do not need to install anything or know Git. You need a GitHub account.

1. **Open the app** and go to the **Tools** tab. Open **How well do my games run?**.
2. **Press "Add a result"**, either at the top of the screen or beside the game you tested.
3. **Fill in the form.** Choose the rating, and write the emulator and core you used, the settings that helped, the system name and version (for example "ArkOS 6.0"), and your handheld model. Your name or handle is optional.
4. **Press "Make the text", then "Copy".** Nothing is sent anywhere. The text stays on your computer until you paste it.
5. **Open the file on GitHub.** Go to the file for the console, for example `data/compatibility/n64.json` in the repository, and press the pencil icon, **Edit this file**. GitHub will make your own copy of the repository for you.
6. **Paste the entry.** Put the cursor after the `[` at the top of the file and paste. Then delete the two lines of explanation, so that only the part from `{` to `}` is left. If the file already has other results below yours, add a comma after your `}`. Leave the `[` and the `]` where they are.
7. **Save it as a pull request.** Scroll to **Commit changes**. Choose **Create a new branch for this commit and start a pull request**, give it a short title such as "Add result for Example game", and press **Propose changes**.
8. **Wait for the check.** The pull request runs an automatic check of the file. If it fails, the message says which file and which entry is wrong. Fix that entry in the same pull request.

A maintainer reads every pull request. Please don't merge your own.

### Rules for a result

- **Only add what you tested yourself**, or a result from a public source that names the game, the console and an RK3326 handheld, and whose licence allows reuse. If you use a public source, put its link in `source` and its licence in `licence`.
- **Never guess.** If you did not see it, do not add it.
- **Keep old results.** Results change with each emulator and system version, so each one has a date. Add a new entry instead of changing an old one.
- **Only RK3326 handhelds.** Other chips sold as R36S need their own results.
- **No games, BIOS files, passwords or personal details.** Only the result.

## The fields of an entry

Every result is one block between `{` and `}`. Every field below is required, except `licence` and `note`.

| Field | What to put |
|---|---|
| `game` | The game's name, as you know it. |
| `console` | The console's folder name, in lower case, such as `n64`. It must match the file. |
| `rating` | One of `full-speed`, `playable`, `poor`, `does-not-start`. |
| `emulator` | The emulator's name. |
| `core` | The core the emulator used, such as `mupen64plus`. Use `""` if the emulator has none, as with PPSSPP on its own. |
| `settings` | A list of the settings that helped, one text item each. Use `[]` if none. |
| `system` | The system's name and version, such as `ArkOS 6.0`. |
| `board` | The handheld model or board. |
| `tester` | Your name or handle, or `Anonymous`. |
| `date` | The date you tested, as `YYYY-MM-DD`, such as `2026-03-14`. |
| `source` | `Own test` for your own result, or a link for a public source. |
| `licence` | Only for a public source: the licence that lets the data be reused. |
| `note` | Anything else, in a sentence. Optional. |

### An example, for the format only

This is a made-up example to show the shape. It is not a result. Do not copy it into a file.

```json
{
  "game": "Example game name",
  "console": "n64",
  "rating": "playable",
  "emulator": "Example emulator",
  "core": "example-core",
  "settings": ["Example setting"],
  "system": "ArkOS 6.0",
  "board": "Example handheld model",
  "tester": "Anonymous",
  "date": "2026-01-01",
  "source": "Own test"
}
```

## Other lists

Other people keep their own lists. They are not copied into this guide, because each one needs its authors' permission first. Read them there:

- [Compatibility Lists for Retro Handhelds](https://handhelds.wiki/Compatibility_Lists) on the handhelds wiki, RK3326 section.
- [R36S-Game-Compatibility-Lists](https://github.com/GazousGit/R36S-Game-Compatibility-Lists) on GitHub. It has no licence that we could see, so ask its authors before any of its data is added here, and credit them if it is.

## The automatic check

Every pull request runs a check on the files in `data/compatibility/`. It makes sure each entry has all its fields, a known rating, a real date and a console that matches its file. A badly formed entry fails the check, and the message names the file and the entry number, so you can find it.
