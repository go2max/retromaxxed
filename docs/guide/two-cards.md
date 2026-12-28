# Two cards: one for the system and one for games

You can keep the system on one card and your games on a second card. The system card holds the handheld's tools and settings. The games card holds your games and saves.

*Checked against the app's code on 2026-12-28. Not tried on a real handheld yet.*

## When to use two cards

Use two cards when one card is too full, or when you want your games to stay put while you change the system.

## What the app needs from the games card

- It must be formatted as **exFAT**, a card format that both Windows and Mac can read. It must have **one partition** (one section of the card) and no start-up files.
- It must not be your old card, and not a system card. A system card always has a start-up part or more than one part.
- It must not be a drive on your computer.

The app refuses any card that does not match, and says why. Nothing is written to a refused card. If two cards look like the games card, take one out, then check again.

A name such as **ROMS2** is a good name for the games card. The app suggests it if the card is called EASYROMS.

## Where the games go

In step 7 of [Set up a new system card](new-system-card.md), choose one of these:

- **Copy games and saves to the new card.** One card holds everything.
- **Copy games and saves to the games card.** The games go on the second card.

## How the handheld finds the games

The handheld app looks for the games folder each time it runs. It checks **/roms2** first, then **/roms**. It only uses a folder that is a real folder, holds a console's games, and is mounted, so the card is working.

The same game name on two cards counts as two games.

## Starting up

Take out the second card before the first start. Put it back only after the first start is finished.

## Not tested yet

Nobody has put two cards into a real handheld. The steps for doing so are written text only.
