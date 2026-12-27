# RK3326 Studio

**A free, open-source desktop app for looking after your retro handheld.**

If you own an R36S, R36H, Tekko or a similar handheld, you have probably found that simple things are harder than they should be. Which screen does mine have? Is it a clone? How do I add a game without breaking something? Why did my save disappear?

RK3326 Studio aims to answer those questions and do the fiddly parts for you. Plug in your SD card, see what you have, back it up, and manage it from one place. No command line needed.

> [!IMPORTANT]
> **We are in the planning stage. There is nothing to download yet.**
> The features below are what we plan to build. Each one is written up as an [open issue](https://github.com/go2max/rk3326-studio/issues) that anyone can pick up.

## What it will do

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

## Will it work with my handheld?

The app is for handhelds with the **RK3326** chip, running ArkOS, dArkOS or a related system.

Handhelds that look the same can have different parts inside. Some units sold as "R36S" or "Tekko" use another chip that these systems don't support, so the name on the case is not proof. Checking this for you is one of the first things we want to build ([#113](https://github.com/go2max/rk3326-studio/issues/113)).

**Just got one?** Before you play much, copy your SD card to a computer. The cards that come in the box often fail early. The [Handhelds Wiki](https://handhelds.wiki/R36S_Handheld_Wiki) is a good place to start.

## Want to help?

Yes please, and you don't need to be a programmer. You can test on your own handheld, write guides, share photos, report a device we don't know, or write code.

1. Pick an [open issue](https://github.com/go2max/rk3326-studio/issues), or start with a [good first issue](https://github.com/go2max/rk3326-studio/labels/good%20first%20issue).
2. Leave a comment so others know you're on it.
3. Make your change on your own branch.
4. Open a pull request into `main`.

A maintainer reviews every pull request and does the merging. Nobody commits straight to `main`. The [contributing guide](CONTRIBUTING.md) has the steps.

## Photobook

We're collecting photos of handhelds, and screenshots once there is an app to show. See the [photobook](docs/photobook.md) to add yours.

## Our ground rules

- **No games or BIOS files.** We don't host them, link to them or help find them. Bring your own.
- **Back up before changing anything**, and show people what will change first.
- **Say "I don't know"** rather than guess about someone's hardware.
- **Credit the community.** This builds on years of work by the people behind ArkOS, dArkOS, its forks, arkos4clone, EmulationStation, RetroArch and the Handhelds Wiki.

## Who runs this

RK3326 Studio is maintained by [go2max](https://github.com/go2max). It is an independent community project and is not affiliated with any handheld maker, seller or firmware project.

## License

RK3326 Studio is free software under the [GNU General Public License v3.0](LICENSE). You can use, study, share and change it. If you share a changed version, it has to stay open source under the same license.
