# RetroMaxxed

**A free, open-source desktop app for looking after your retro handheld.**

Plug in your handheld's SD card. RetroMaxxed tells you what you have, keeps your saves safe, tidies your games and moves you to a newer system on new cards. You never need the command line.

**[Download it for Mac, Windows or Linux](https://github.com/go2max/retromaxxed/releases)**, then follow the [first steps](docs/guide/index.md). The website is **[retromaxxed.com](https://retromaxxed.com/)**.

**On a Mac**, the first start is blocked because the app isn't signed: open it once, then go to **System Settings, Privacy & Security** and press **Open Anyway**. [Step by step](docs/guide/first-start-mac.md)

![The app showing a sample card: "Set up for an RK3326 handheld"](docs/images/app-card-light.png)

## Built on a real handheld

RetroMaxxed is built and tested on a **Tekko**, an R36S clone with the RK3326 chip. Its steps are tried on that handheld's own cards before they go into the app.

| | Where it stands |
|---|---|
| **New system card** (TF1) | In everyday use. It starts, shows every console, and runs games smoother than the card that came in the box |
| **New games card** (TF2) | In everyday use. Every game was copied and checked file by file against the old card |
| **The card from the box** | Backed up, repaired, and used to test saves, system files and the move to dArkOS. It now holds dArkOS, written and checked. Its first start on the handheld is next |
| **Saves** | Hundreds of real saves checked on copies, and saves from other emulators converted so they load |
| **The app's own write buttons** | Tried on practice cards so far. The real cards above were made with the same steps, run by hand |
| **The handheld app** | Not tried on a real handheld yet |

Before you let any tool change your card, copy it to your computer, and only write to a card you can afford to lose.

## What it does

### Know your card
- Opens your SD card by itself when you plug it in.
- Tells you which chip the card was made for, or says it isn't sure.
- Remembers your cards by the names you give them, and works with several card readers at once.
- Recognises about 40 screens, shows which handhelds use yours, and warns about likely clones.
- Shows a map of the card's parts, and lists its hardware files with their fingerprints.
- Copies a short card report to paste when you ask for help. It holds no game names or personal details.

### Keep your saves safe
- Copies your saves, BIOS files, settings and hardware files to your computer in one click, then checks the copy.
- Keeps copies of your saves on this computer when you ask it to, and puts an older copy back after showing you a preview.
- Sets how often RetroArch saves your in-game progress, so a flat battery loses less.
- Shares one save as a zip file, and exports your save list as a spreadsheet.

### Tidy your games
- Searches your games, grouped by console, with a console filter.
- Finds duplicate games, suggests which copy to keep by region and revision (or asks you when it can't tell), and sets the extra copies aside after showing you exactly what will move. It never deletes a game.
- Finds games with no picture, or a stand-in such as a cartridge drawing, and can show the real gameplay beside it.
- Changes a game's picture when you drop a new one onto it.
- Joins and shrinks games that come on several discs.
- Adds, switches off and removes Game Genie, GameShark, Action Replay and Code Breaker codes.

### Fix problems
- Gives you one list of what's wrong with a card, worst first, with what to do about each.
- Lists games that drop back to the menu, and suggests repairs. For a game that breaks partway, it tries one step at a time on a copy.
- Shows the logs this computer can open, explains common problems and suggests fixes.
- Keeps a history of its changes on the card so you can undo them, and a plain text record of every repair.

### Move to a newer system
- Walks you through setting up new cards with a maintained system: it copies your games and saves, writes and checks the new cards, asks which handheld you have, and brings everything over.
- Downloads the new system for you when its project publishes it on GitHub, and checks the file.
- Leaves your old card alone, and lets you do a practice run first.

### Everyday helpers
- Writes your Wi-Fi name and password to the card, after a preview.
- Sets Mac leftover files aside, and can do this each time you eject a card.
- A Tools tab with small helpers: check whether a card's size is real, time the card, check BIOS and start-up files, tag games, make a printable button sheet, and more.
- Ejects the card safely.

## The handheld app

An optional companion for the things only the handheld can do. The desktop app adds it to your card only when you say so, and can take it off again. It hasn't been tried on a real handheld yet.

- Records play time, and notes games that drop back to the menu.
- Sets the volume at start-up, and the time zone and clock.
- Changes the menu's background pictures at every start or once a day.
- Applies speed settings for heavy consoles such as PSP, N64 and Dreamcast. See [Make heavy games smoother](docs/guide/smoother-games.md).
- Adds a few screens to the handheld's Tools menu: a leaderboard, badges, find a game, find duplicates, save copies and a status page.

The two apps share settings through a folder on the card, so no Wi-Fi is needed. [See how they fit together](docs/how-it-fits-together.md).

## Will it work with my handheld?

**Tekko (R36S clone):** yes. It's the handheld the app is built on, with ArkOS or dArkOS.

**Other RK3326 handhelds** with ArkOS, dArkOS or a related system, such as the R36S and R36H, should work but haven't been tried yet. If you try one, [tell us how it went](https://github.com/go2max/retromaxxed/issues/new?template=device-report.yml).

Handhelds that look the same can have different parts inside, so the app checks your card first and tells you what it found ([#113](https://github.com/go2max/retromaxxed/issues/113)).

**Just got one?** Copy its SD card to your computer before you play much. The cards that come in the box often fail early. The [Handhelds Wiki](https://handhelds.wiki/R36S_Handheld_Wiki) is a good place to start.

## Try it

[Download it](https://github.com/go2max/retromaxxed/releases) and start with the [plain-English guide](docs/guide/index.md). There's a **sample card** built in, so you can look around without a handheld.

To run it from the source code, install [Node.js](https://nodejs.org) 22.12 or newer and follow the [setup steps](CONTRIBUTING.md#code-setup).

## What's next

Planned, not built yet. These come from testing on the Tekko.

| | |
|---|---|
| **The save moves with the game** | When duplicates are tidied, move the save onto the copy that's kept, and keep the other saves as backups |
| **Saves that land in the right place** | After any copy or restore, check that each save sits next to the game the emulator loads, with the right name, type and size. Convert saves made by other emulators |
| **Auto save on from the start** | Turn auto save on for every new card, so nobody has to find the setting |
| **Fix damaged system files** | Put back broken stock scripts and tools from known good copies by themselves, and tell you afterwards |
| **"Which version?" chooser** | When a search finds the same game on several consoles or versions, show each copy with its console, version, save and last played date |
| **Play time in the desktop app** | Show the handheld's play time per game, what's playing now, and recent games by the days you actually played |
| **After you play** | Ask whether you liked a new game: keep it, remove it or move it |

The full plan is in the [open issues](https://github.com/go2max/retromaxxed/issues), and anyone can pick one up.

## Want to help?

Yes please, and you don't need to be a programmer. You can test on your own handheld, write guides, share photos, report a device we don't know, or write code.

1. Pick an [open issue](https://github.com/go2max/retromaxxed/issues), or start with a [good first issue](https://github.com/go2max/retromaxxed/labels/good%20first%20issue).
2. Leave a comment so others know you're on it.
3. Make your change on your own branch.
4. Open a pull request into `main`.

A maintainer reviews every pull request and does the merging. Nobody commits straight to `main`. The [contributing guide](CONTRIBUTING.md) has the steps.

Screenshots of the app and photos of people's handhelds live in the [photobook](docs/photobook.md). Add yours!

**Want to chip in?** RetroMaxxed is free. If it helped you, you can [support it on Ko-fi](https://ko-fi.com/go2damax).

## Our ground rules

- **No pirated games or BIOS files.** We don't host them, link to them or help find them. Bring your own. Homebrew games shared by the people who made them are welcome.
- **Back up before changing anything**, and show people what will change first.
- **Say "I don't know"** rather than guess about someone's hardware.
- **Follow the [content policy](docs/content-policy.md).** It says what may not be posted, what we do about it, and how to ask for something to be taken down.
- **Credit the community.** This builds on years of work by the people behind ArkOS, dArkOS and its forks, arkos4clone, EmulationStation, RetroArch, the Libretro thumbnail and cheat code collections, and the Handhelds Wiki.

## Who runs this

RetroMaxxed is maintained by [go2max](https://github.com/go2max). It's an independent community project, not connected to any handheld maker, seller or firmware project.

## Code signing policy

The downloads aren't signed yet. [How signing will work, and what the app sends](docs/code-signing-policy.md).

## License

RetroMaxxed is free software under the [GNU General Public License v3.0](LICENSE). You can use, study, share and change it. If you share a changed version, it has to stay open source under the same license. The libraries, programs and data it uses, with their licences, are listed in [CREDITS.md](CREDITS.md).
