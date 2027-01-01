# Our small app on the handheld

RetroMaxxed has a small companion app that runs on the handheld. It does a few things only the handheld can do: set the volume at start-up, change background pictures, keep play time, and set the clock. Everything it adds is on your card or in one small folder on the handheld.

## Is it on my card?

Only if you added it. Nothing is put on the card until you press **Add it to this card**.

## Add it

1. Open the **Handheld** tab in the desktop app, with your card in.
2. In the **Handheld app** section, press **Add it to this card**. The app says what it is for and that it can be removed.
3. Put the card in your handheld, open **Options**, then **Tools**, and choose **RetroMaxxed**. You only do this once. The first time, it asks yes or no. Choose yes to install it.
4. The settings take effect at the next start.

Press **See it on GitHub** to read the code first.

Other tools ask the same question before they need the app. The question is always **Yes, add it**, **See it on GitHub** or **Not now**.

This version of RetroMaxxed includes version 1.1.0 of the handheld app. If the copy on a card is newer than the one on the handheld, the **Update** entry appears in the handheld's menu.

## What it adds to your card

Everything is in your games folder (`roms`, or `roms2` if you have a second card).

- `tools/RetroMaxxed.sh`: the entry in the handheld's **Tools** menu.
- `rk3326-studio/settings.conf`: your choices, as plain lines of text.
- `rk3326-studio/backgrounds/`: the pictures for the rotation. Each one is JPEG or PNG, under 2 MB.
- `rk3326-studio/collections/`: lists of games you made into a set.
- `rk3326-studio/tags.json`: game tags.
- `rk3326-studio/games.jsonl`, `plays.jsonl` and `plays-totals.jsonl`: play records. Quick exits and play time only.
- `rk3326-studio/find-index.tsv`: the list used by **Find a game**.
- `rk3326-studio/handheld-changes.txt`, `handheld-test.txt`, `sleep-tests.txt`, `facts-for-project.txt`, `wifi-check.txt`, `ssh-request.txt` and `ssh-answer.txt`: plain records of what it did and found.
- `rk3326-studio/state/`, `helper.json` and the rest of the folder: the app's own working files.
- `.rk3326-studio/`: copies of old game lists from **Clean up Last Played**, and pictures that were taken out of the rotation. Nothing here is deleted by the app.

The handheld also keeps a small list of what it changed, and the original of each file it replaced. That is in `/var/lib/rk3326-studio/` on the handheld, not on your card.

## Settings you can change

From the desktop app's **Handheld** tab, you can change:

- **Startup volume**: the volume when the handheld starts. Choose **Leave as it is** to keep the system's own.
- **Time zone** and **Clock**: the handheld's time zone, and whether to set its clock from the card. The app asks you before it changes the clock.
- **Backgrounds**: off, change at every start, or change once a day.
- **Use these for the screensaver too**: the same pictures for the menu's screensaver.
- **Record play time and games that won't start**: keeps play records, and notes games that drop back to the menu.
- **Emulator settings**: the speed presets for PSP, N64 and Dreamcast. See [Make heavy games smoother](smoother-games.md).
- The console menu: which consoles are hidden, and their order.

## What it changes on the handheld

- Two small services that run at start-up, and a start-up script.
- Two hooks that run when a game starts and ends.
- The screensaver and log settings in the menu and RetroArch files, one line at a time. The old line of each is kept.
- The time zone file, if you asked for a time zone.
- Pictures for the theme, when you chose one. The original picture is saved beside it first.
- The volume service of the system, switched off while the app's volume is set.

Each of these is recorded, so removal can put it back.

## Use it on the handheld

Open **Options**, then **Tools**, then **RetroMaxxed**. The menu has:

- **Leaderboard**: your most played games and total time.
- **Badges**: the badges from the desktop app.
- **What next?**: one random game idea. It never starts a game.
- **Clean up Last Played**: clears the "last played" counts. Copies of the old lists are kept.
- **Find a game**: type letters, or browse by first letter. Results are grouped by console, with a count for each, such as "Super Nintendo (4)". Choose a console name to show only that one. Choose "All consoles" to show them all again. Accents are ignored, so `pokemon` finds `Pokémon`. The shoulder buttons (L1 and R1) move the list a page at a time. They do not jump from one console to the next.
- **Status**: the app's version and settings.
- **Test this handheld**: a screen to try the buttons, the screen colours and the sound.
- **Sleep and battery test**: measures what the battery loses while the handheld sleeps. See below.
- **Facts for the project**: writes what the project needs to know about this handheld to one text file, its battery and sleep included. You can read and copy it in the desktop app. Nothing is sent.
- **Update**: shown only when a newer version is on the card.
- **Remove**: see below.

Use the d-pad to move. The screen shows which button does what. **B** always goes back.

## Test the sleep and the battery

1. Charge the handheld, then unplug it.
2. Open **Sleep and battery test** and choose **Yes**. It writes down the charge.
3. Leave the app, start a game and save in it. Press the power button once, so the handheld sleeps.
4. Leave it for an hour or more. Overnight is best.
5. Wake it. Look whether the game is still there, and whether your save loads.
6. Open **Sleep and battery test** again and choose to see the result. It asks about the game and the save.

The result says how long the handheld really slept, what the battery lost, and how much that is an hour. Some systems can't tell how long they slept, and then it says so. If the handheld switched off or restarted, it says that instead. The battery is read in whole percents, so a short test says little.

The app doesn't put the handheld to sleep and changes no setting. The newest 20 results are kept on your card, and the newest 5 are added to **Facts for the project** the next time you choose it.

## Remove it

You can remove it in two ways:

- In the desktop app's **Handheld** tab, press **Remove the handheld app**.
- On the handheld, open **Options**, then **Tools**, then **RetroMaxxed**, then **Remove**. Press **No** if you change your mind. The default is **No**.

Removal puts back every file and setting the app changed. It deletes the app's own files, and then the app itself. Your pictures and play records stay. Removal does not undo a **Clean up Last Played**: the counts stay cleared, and the copies stay in `.rk3326-studio/`.

If a change cannot be put back, the app keeps its record and says so. Open it again from the **Tools** menu to finish.

## Not tried yet

None of this has been tried on a real handheld. Several things are assumed, such as how the system runs its tools menu and where its settings are. The steps are written down, but nobody has run them on hardware yet.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*
