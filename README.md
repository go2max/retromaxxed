# RK3326 Studio

**A free, open-source desktop app for looking after your retro handheld.**

Plug in your handheld's SD card. RK3326 Studio tells you what you have, keeps your saves safe, tidies your games and helps you move to a newer system. You never need the command line.

It's made for the R36S, R36H, Tekko and other handhelds with the RK3326 chip.

![The app showing a sample card: "Set up for an RK3326 handheld"](docs/images/app-card-light.png)

> [!IMPORTANT]
> **This is an early version.**
> It has been tested on real cards in a Tekko, an R36S clone. Two new cards made this way, a system card and a games card, are now the owner's everyday cards. The original card that came in the box was backed up, repaired, used to test saves and system files, then rewritten with dArkOS, a newer system; it is written and checked, and its first start on the handheld is next. Those cards were made with the same steps the app is built on, run from the command line. The app's own buttons for writing a card have so far only run on practice cards. Copy your card to your computer first, and only write to a card you can afford to lose.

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
- Shares one save as a zip file, and exports your save list as a spreadsheet.
- Sets how often RetroArch saves your in-game progress, so a flat battery loses less.

### Tidy your games
- Searches your games, grouped by console, with a console filter.
- Finds duplicate games and sets the extra copies aside, after showing you exactly what will move. It never deletes a game.
- Finds games with no picture, or a stand-in such as a cartridge drawing, and can show the real gameplay beside it.
- Changes a game's picture when you drop a new one onto it.
- Joins and shrinks games that come on several discs.
- Adds, switches off and removes Game Genie, GameShark, Action Replay and Code Breaker codes.

### Fix problems
- Gives you one list of what is wrong with a card, worst first, with what to do about each.
- Lists games that drop back to the menu, and suggests repairs. For a game that breaks partway, it tries one step at a time on a copy.
- Shows the logs this computer can open, explains common problems and suggests fixes.
- Keeps a history of its changes on the card so you can undo them, and a plain text record of every repair.

### Move to a newer system
- Walks you through moving to a maintained system on new cards. It copies your games and saves, writes and checks the new cards, asks which handheld you have, and brings everything over.
- Downloads the new system for you when its project publishes it on GitHub, and checks the file.
- Your old card is left alone, and you can do a practice run first.

### Everyday helpers
- Writes your Wi-Fi name and password to the card, after a preview.
- Sets Mac leftover files aside, and can do this each time you eject a card.
- A Tools tab with small helpers: check whether a card's size is real, time the card, check BIOS and start-up files, tag games, make a printable button sheet, and more.
- Ejects the card safely.

## Try it

**[Download it for Mac, Windows or Linux](https://github.com/go2max/rk3326-studio/releases)**, then follow the [first steps](docs/guide/index.md).

There's a **sample card** built in, so you can look around without a handheld.

To run it from the source code, install [Node.js](https://nodejs.org) 22.12 or newer and follow the [setup steps](CONTRIBUTING.md#code-setup). If you try it with your own card, [tell us what it said](https://github.com/go2max/rk3326-studio/issues/new?template=device-report.yml).

New to handhelds or GitHub? Start with the [plain-English guide](docs/guide/index.md).

## Will it work with my handheld?

It's for handhelds with the **RK3326** chip running ArkOS, dArkOS or a related system.

The name on the case is not proof. Some units sold as "R36S" or "Tekko" use a different chip that these systems don't support. That's why the app checks the card first ([#113](https://github.com/go2max/rk3326-studio/issues/113)).

**Just got one?** Copy its SD card to your computer before you play much. The cards that come in the box often fail early. The [Handhelds Wiki](https://handhelds.wiki/R36S_Handheld_Wiki) is a good place to start.

## Two apps, one project

**The desktop app** runs on your computer and manages the card. It works fully on its own.

**The handheld app** is an optional companion for things that can only happen on the handheld. It counts play time, sets the start-up volume, rotates background pictures, tidies Last Played and keeps a leaderboard. The desktop app adds it only when you say so, and can remove it again. It hasn't been tried on a real handheld yet.

The two apps share settings through a folder on the card, so no Wi-Fi is needed. [See how they fit together](docs/how-it-fits-together.md).

## What's next

These are planned, not built yet. Ideas come from people testing on their own handhelds.

| | |
|---|---|
| **One game, one copy** | Pick the best version of each game (a checked copy, the newest revision, your region), move its save next to it, and offer to set the rest aside |
| **Saves that land in the right place** | After any copy or restore, check that each save sits next to the game the emulator loads, with the right name, type and size. Convert saves made by other emulators |
| **Auto save on from the start** | Turn auto save on for every new card, so nobody has to find the setting |
| **Fix damaged system files** | Put back broken stock scripts and tools from known good copies by themselves, and tell you afterwards |
| **"Which version?" chooser** | When a search finds the same game on several consoles or versions, show each copy with its console, version, save and last played date |
| **Play time in the desktop app** | Show the handheld's play time per game, what's playing now, and recent games by the days you actually played |
| **After you play** | Ask whether you liked a new game: keep it, remove it or move it |

The full plan is in the [open issues](https://github.com/go2max/rk3326-studio/issues), and anyone can pick one up.

## Want to help?

Yes please, and you don't need to be a programmer. You can test on your own handheld, write guides, share photos, report a device we don't know, or write code.

1. Pick an [open issue](https://github.com/go2max/rk3326-studio/issues), or start with a [good first issue](https://github.com/go2max/rk3326-studio/labels/good%20first%20issue).
2. Leave a comment so others know you're on it.
3. Make your change on your own branch.
4. Open a pull request into `main`.

A maintainer reviews every pull request and does the merging. Nobody commits straight to `main`. The [contributing guide](CONTRIBUTING.md) has the steps.

Screenshots of the app and photos of people's handhelds live in the [photobook](docs/photobook.md). Add yours!

## Our ground rules

- **No pirated games or BIOS files.** We don't host them, link to them or help find them. Bring your own. Homebrew games shared by the people who made them are welcome.
- **Back up before changing anything**, and show people what will change first.
- **Say "I don't know"** rather than guess about someone's hardware.
- **Follow the [content policy](docs/content-policy.md).** It says what may not be posted, what we do about it, and how to ask for something to be taken down.
- **Credit the community.** This builds on years of work by the people behind ArkOS, dArkOS and its forks, arkos4clone, EmulationStation, RetroArch, the Libretro thumbnail and cheat code collections, and the Handhelds Wiki.

## Who runs this

RK3326 Studio is maintained by [go2max](https://github.com/go2max). It's an independent community project, not connected to any handheld maker, seller or firmware project.

## License

RK3326 Studio is free software under the [GNU General Public License v3.0](LICENSE). You can use, study, share and change it. If you share a changed version, it has to stay open source under the same license. The libraries, programs and data it uses, with their licences, are listed in [CREDITS.md](CREDITS.md).
