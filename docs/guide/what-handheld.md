# What handheld do I have?

The name on the box does not prove what is inside. The chip is the main processor. Some units sold as "R36S" or "Tekko" use a different chip from the one these systems support. Only the card can tell you, and even then the app can only say what it most likely is.

*Checked against the app's code on 2026-12-28. Not tried on a real handheld yet.*

## Check your card

1. Put your card in your computer with a card reader.
2. Open RK3326 Studio.
3. Open the **Tools** tab, then **Check a new handheld's card**.
4. Read the answer. The app does not change the card.

## What the answer means

- "The hardware files are for RK3326 or PX30." Good. Your handheld is the kind these systems support.
- "This card is made for ..., not an RK3326 or PX30 handheld. Do not write a system to this card." None of the systems in this guide will run on it.
- "We can't tell which board you have from this card, so no hardware file is offered." That is not a pass. Check the board inside the handheld, or send a device report (see [Ask for help safely](ask-for-help.md)).

## The screen

The app can name a screen from the hardware files. Its own words say this narrows it down but does not prove which handheld you have. A file for the wrong screen can look complete.

## Systems the app can move you to

These are maintained, and the app knows how to set them up:

- **dArkOSRE**, a build for R36S devices and clones.
- **dArkOSen**, for genuine R36 devices and clones. You choose your handheld with a file called SELECT MODEL.bat on the card.
- **dArkOS**, for select RK3326 and RK3566 handhelds.
- **arkos4clone**, for clone and other RK3326 handhelds.

ArkOS is no longer maintained. If you run ArkOS, the app's move steps can help you move to one of the systems above on a new card.

## Warnings from the app

- Some V20 clones are reported to risk permanent speaker damage under arkos4clone. Check your board before you use that image.
- Some systems say the first start needs the charger left out. Read the warnings your chosen system shows.
