# Make a games card

Some handhelds keep their system on one card and their games on a second card. A games card is one card, set up for games only. The app can prepare one for you. **This erases everything on the card you choose.**

## Before you start

- Use a card you can afford to erase. Copy anything you want to keep first.
- Take out any card you do not want the app to see, so it can only see the one you chose.

## Steps

1. Find **Make a games card**. It is on the start page, under **Only a new card for games**. It is also on the **Overview** tab: for an ArkOS card it is under **This system**, and for other cards it is under **Use this card for games**.
2. Under **Choose the card**, pick the card in your reader.
3. Press **Copy this card's files to this computer first** if you want a copy of the card first.
4. Tick **I understand that everything on this card will be erased.** The button stays off until you tick it.
5. Press **Format this card**.
6. Wait until the app says **The card is ready**. It checks the card by reading and writing a small test file.

## If the card is not ready

- **Not ready**: the app says why. Choose **Start again** and fix the problem, or use another card.
- **The format did not finish**: the card may be in an unknown state. Do not use it. Choose **Start again** and format it again, or use a new card.
- **Nothing was changed**: you said no to the computer's permission prompt, so the card was not touched.
- A Mac did not let the app use the card: the page says "Your Mac didn't let this app use the card". Open System Settings, Privacy & Security, Files and Folders, and turn on **Removable Volumes** for RK3326 Studio. Then try again. Nothing was written. See the Help entry "Your Mac didn't let this app use the card".

## The app refuses some cards

The app will not format a card that looks like a system card. That includes cards with names such as BOOT or ROOTFS, and cards with Linux parts. This protects your system card. If the app refuses, check that you chose the right card.

## On the handheld

When the card is ready, the app shows the steps for the handheld. Put the card in the second slot, start the handheld, then open **Options**, then Advanced, and choose **Switch to SD2 for Roms**. These steps are the app's own words. They have not been tried on a real handheld yet.

Read [Two cards: one for the system and one for games](two-cards.md) for how the two cards work together.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*
