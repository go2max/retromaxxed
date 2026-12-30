# Set up my new cards: from your old card to two new cards

This page is the guided way to make two new cards from your old one. You do not need Terminal. You put in one card at a time, and the app says what to do next.

**Where to find it:** on the start page, under **New cards for my handheld**, press **Set up my new cards**.

## Before you start

- Keep your old card safe. The app only reads it.
- Have one card reader, and two new cards. The first new card becomes the system card. The second becomes the games card. One new card is not enough: the games of the old card need the second one.
- Have free room on this computer about the size of the old card. The page says how much the copy needs and how much is free, before anything is copied.
- Allow about an hour and a half in all.
- Everything on the two new cards is removed. Use cards you can afford to lose.

## The steps

Each step has one main green button. Next to it, or below it, there is a quiet link or **Leave for now**. You can leave at any step. The steps are saved, and the card is checked again before anything is done with it.

1. **Keep the old card safe.** About 40 minutes for a 58 GB card, measured on one Mac. You can walk away while it runs. Put in the old card, choose it in the list, then press **Copy the old card**. The app makes one copy of the whole card and checks the copy. The old card is not changed. If you already have a whole copy of the old card, for example an image file made with dd, choose **Use a copy I already have**. A file dialog opens, and you choose the `.img` file. The app only reads it. It never writes to it, renames it or puts a file beside it. It checks, one thing at a time: the file is a plain file (not a link), it is readable, it is a whole number of 512-byte sectors, its partition table is complete (a cut-off copy is refused, and the page says how much is missing) and a handheld's system is on it. A packed copy (`.xz`, `.gz`, `.zip`) is refused: unpack it first. The app cannot tell whether a copy you already have was checked against its card, and it says so on the page. If the app made a good copy before, the page offers the copy from that day first (its button says the day), and then a link to choose another copy. The page says where the copy goes, and how much room it needs and how much is free. If there is not enough room, the page says how much more is needed, before anything is copied. Press **Choose another place** to pick another folder or drive, then **Check again**.
2. **The system card.** About 5 minutes. Put in the first new card, choose it in the list, type **ERASE** once, then press **Write this card**. The app writes the system part, makes the last part fill the card, reads everything back, and ejects the card.
3. **The games card.** About 25 minutes for 39 GB, measured on one Mac. You can walk away while it runs. Put in the second new card, type **ERASE**, then press **Write this card**. The app makes the card ready, copies the saves first, then the games. A game known to be damaged is left out.
4. **Into the handheld.** The system card goes in the slot called TF1, and the games card in TF2. Then, on the handheld (not on this computer): Options, Advanced, Switch to SD2 for Roms.

At the end the page says that your cards are ready. Start the handheld with them and try a few games and saves. Keep the old card and its copy until you are sure everything is there.

## Both cards at once

If the app finds two empty new cards in the reader, the system-card step offers **Write both cards now**. The page then asks which card becomes the system card, and writes both cards at the same time, each with its own ERASE and its own Stop.

## When a card is turned away

The page says why, beside the card you chose. Examples: the card is your old card, it is too small, or it has files on it that are not ours. Nothing is changed on a card that is turned away. Choose the right card from the list.

## Typing ERASE

ERASE belongs to one card, in one slot. You type it once for that card. The app keeps the word only while that same card stays in the same slot.

You have to type ERASE again when:

- the card was taken out during a step, or another card is in the slot now;
- the app was closed and opened again.

If the same card is still in the slot after a stop, a declined password or a failed write, you do not type it again. Press the button on the page.

## If something stops

On a Mac, the page may say "Your Mac didn't let this app use the card". The button on the page opens System Settings at Removable Volumes. Turn it on for RetroMaxxed, then go on from the same step. Nothing was written.

- **Stop** stops a step at once. Nothing on the card is changed by the stop itself, and the step can be started again.
- If the card is taken out while a step runs, put it back, then type ERASE again before you press the button. The app treats it as a card it has not seen since.
- If the app is closed while a step runs, open it again. The step is checked again before anything else happens.
- Closing the window during a write asks what to do. The app can close by itself as soon as the card is finished.

## How it works (for "Let me decide")

Choose **Let me decide** in **Settings**, at the bottom left, under **How much it does**. The page then shows what each step does, in short lines. **Do it for me** hides them.

## Keyboard

The steps work with the keyboard only. When a step opens, the focus goes to its title, and Tab goes on through the page in order.

## Steps saved part way

If you leave in the middle, the start page says so. It offers **Go on with my new cards**, which picks up the steps where they stopped, and **Start over**. Start over asks once. It forgets the steps and keeps the copy of the old card. No card is touched.

## Practice first

Choose **Try it with practice cards first**, beside **Set up my new cards** on the start page. It uses made-up cards in a temporary folder. No real card is used. Use it once before you use your own cards.

## Another system instead

To put a different system on a card, use **Put another system on a card** on the start page. That is the older way, with its own steps and its own backup place. It is not these steps.

## See also

- [Two cards: one for the system and one for games](two-cards.md)
- [Set up a new system card](new-system-card.md)
- [Start here](index.md)

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet. It is new in this version and has not been tried on real cards yet. The times are from one Mac with the owner's cards.*
