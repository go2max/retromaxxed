# RK3326 Studio

**A free, open-source desktop app for looking after your retro handheld.**

If you own an R36S, R36H, Tekko or a similar handheld, you have probably found that simple things are harder than they should be. Which screen does mine have? Is it a clone? How do I add a game without breaking something? Why did my save disappear?

RK3326 Studio aims to answer those questions and do the fiddly parts for you. Plug in your SD card, see what you have, back it up, and manage it from one place. No command line needed.

![The app showing a sample card: "Set up for an RK3326 handheld"](docs/images/app-card-light.png)

**[Download it for Mac, Windows or Linux](https://github.com/go2max/rk3326-studio/releases)**, then follow the [first steps](docs/guide/index.md).

> [!IMPORTANT]
> **This is a very early version.**
> The parts that erase and write a whole card, and the small app for the handheld, have been tested on computers, but hardly on real cards and handhelds. Copy everything off your card first, and only write to a card you can afford to lose. What comes next is written up as [open issues](https://github.com/go2max/rk3326-studio/issues) that anyone can pick up.

## What works today

**See what you have**

- Opens your SD card by itself when you plug it in, and remembers your cards by the names you give them
- Tells you which chip and screen the card was made for, or says it isn't sure
- Shows a map of the card's parts, and one list of problems with what to do about each

**Keep it safe**

- Copies your saves, BIOS files, settings and hardware files to your computer, and checks every copy
- Shows you each change first and keeps a history on the card, so you can undo it
- Uses a separate job with your permission to write a card, and refuses your computer's own drives

**Set up new cards**

- Leads you from the old card to a card for the system and a card for the games, with a practice run first
- Gets the newest system from the project's own page, or takes the file you downloaded
- Fills a card from a folder or from a copy of your old card, and works on several cards at once

**Look after your games**

- Adds, sorts, tags and searches games, and sets extra copies aside
- Joins and shrinks games with several discs
- Finds missing pictures, and lets you drop a new one onto a game
- Adds and switches cheat codes
- Finds damaged games, games that drop back to the menu, and saves that didn't make it

**On the handheld**

- An optional small app sets the volume, brightness, clock and other settings when it starts. It is only added when you say so, and can be removed again

**When you're stuck**

- A Help tab explains about 250 words and problems without the internet
- A sample card lets you try everything without a handheld

If you try it, [tell us what it said](https://github.com/go2max/rk3326-studio/issues/new?template=device-report.yml).

To run it from the source code, install [Node.js](https://nodejs.org) 22.12 or newer and follow the [setup steps](CONTRIBUTING.md#code-setup).

## What we're building

| | |
|---|---|
| **Know your device** | Identify the board, screen and system on your card, and say so honestly when it can't tell |
| **Keep you safe** | Back up saves, BIOS and screen files first, and never touch your computer's own drives |
| **Set up a new card** | Help you choose a system that supports your board, then flash and check the card |
| **Manage your games** | Add, sort, tag and tidy games, box art, music and screenshots |
| **Work over Wi-Fi** | Change games and settings without taking the card out |
| **Fix problems** | Walk you through black screens, missing saves, wrong clocks and slow cards |
| **Play together** | Set up a "LAN party" between handhelds in the same room |

```mermaid
flowchart LR
    A[Plug in your card] --> B[See what you have]
    B --> C[Back it up]
    C --> D[Flash, fix or tidy]
    D --> E[Play]
```

## Two apps, one project

**The desktop app** runs on your computer and manages the card. **The handheld app** is an optional companion inside the handheld, for things that can only happen there, such as setting the volume at start-up or counting play time. It can set the startup volume, rotate background pictures, tidy Last Played and keep a leaderboard. It hasn't been tried on a real handheld yet. They share settings through a folder on your card, so no Wi-Fi is needed.

The desktop app works fully on its own. [See what each one does](docs/how-it-fits-together.md).

## Will it work with my handheld?

The app is for handhelds with the **RK3326** chip, running ArkOS, dArkOS or a related system.

Handhelds that look the same can have different parts inside. Some units sold as "R36S" or "Tekko" use another chip that these systems don't support, so the name on the case is not proof. That's why the first thing the app does is check the card ([#113](https://github.com/go2max/rk3326-studio/issues/113)).

**Just got one?** Before you play much, copy your SD card to a computer. The cards that come in the box often fail early. The [Handhelds Wiki](https://handhelds.wiki/R36S_Handheld_Wiki) is a good place to start.

New to handhelds or GitHub? Start with the [plain-English guide](docs/guide/index.md).

## Want to help?

Yes please, and you don't need to be a programmer. You can test on your own handheld, write guides, share photos, report a device we don't know, or write code.

1. Pick an [open issue](https://github.com/go2max/rk3326-studio/issues), or start with a [good first issue](https://github.com/go2max/rk3326-studio/labels/good%20first%20issue).
2. Leave a comment so others know you're on it.
3. Make your change on your own branch.
4. Open a pull request into `main`.

A maintainer reviews every pull request and does the merging. Nobody commits straight to `main`. The [contributing guide](CONTRIBUTING.md) has the steps.

## Photobook

Screenshots of the app and photos of people's handhelds live in the [photobook](docs/photobook.md). Add yours!

## Our ground rules

- **No pirated games or BIOS files.** We don't host them, link to them or help find them. Bring your own. Homebrew games shared by the people who made them are welcome.
- **Back up before changing anything**, and show people what will change first.
- **Say "I don't know"** rather than guess about someone's hardware.
- **Read the [content policy](docs/content-policy.md).** It says what may not be posted, what we do about it, and how to ask for something to be taken down.
- **Credit the community.** This builds on years of work by the people behind ArkOS, dArkOS, its forks, arkos4clone, EmulationStation, RetroArch, the Libretro thumbnail and cheat code collections and the Handhelds Wiki.

## Who runs this

RK3326 Studio is maintained by [go2max](https://github.com/go2max). It is an independent community project and is not affiliated with any handheld maker, seller or firmware project.

## License

RK3326 Studio is free software under the [GNU General Public License v3.0](LICENSE). The libraries, programs and data we use, with their licences, are listed in [CREDITS.md](CREDITS.md). You can use, study, share and change it. If you share a changed version, it has to stay open source under the same license.
