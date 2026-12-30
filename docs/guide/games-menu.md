# Games start and go back to the menu

Some games start, then drop back to the main menu straight away. The handheld can record this, and the app lists the games it recorded.

## Turn on recording

1. Open the **Handheld** tab in the app, and find the **Recording** section.
2. Tick **Record play time and games that won't start**. The handheld then notes each game that drops back to the menu.
3. Play the games again, then open the **Games** tab.

The app says "Dropped back to the menu" and how many times, with the last time it happened.

## What the app can find

The app only reports a problem when the file itself shows it. When it is unsure, it reports nothing. It can name these:

- An empty file (0 bytes).
- A damaged archive.
- A file of the wrong type for the console.
- A game in the wrong folder for its console.
- Missing track names for a multi-disc game.
- A missing BIOS file (a system file some emulators need to start). You need to provide this file yourself. The app does not say where to get it.
- A file it could not read. The app says so, and does not call it fine.

## Fixes the app can do

For some problems, the app offers a fix. Each fix shows you first, and nothing changes until you apply it.

- Switch the emulator (the program that runs the game) to one of the emulator parts, called cores, listed for that console.
- Fix track names for a multi-disc game.
- Move the game to the right folder.

You can undo a fix in the **History** tab.

## Fix a game that breaks partway

If a game starts and then breaks at a set spot, see [A game starts, then breaks partway](game-breaks.md).

## Fixes only you can do

- Copy the game file again from your own copy.
- Add the missing BIOS file yourself.

Keep the old file until the new one works.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*
