# Play together on two handhelds

This shows whether two handhelds can play one game together, and gives the steps for connecting them. The check only reads. It copies no games and changes nothing on either card.

## Before you start

- Put both cards in this computer, in two readers.
- Make sure each handheld has the same game file, on its own card. The app cannot copy games between them.
- Each handheld needs Wi-Fi: built in, or a USB adapter that the Wi-Fi adapter list in the Tools tab shows as working.

## Steps

1. Open the **Tools** tab, then **Play together**, in the **Handheld** group.
2. Press **Look for the other card**, then choose the second card.
3. Press **Look for games on this card**, then choose the game. Both handhelds need that same game.
4. Press **Check the two cards**.

## Reading the answers

Each line says **Yes**, **No** or **Can't tell**.

- **Is the same game file on both?** It must be the exact same file, so the app compares a checksum of each copy.
- **Is the same emulator and version on both?** The app cannot read this yet. Look it up on each handheld, and make sure they match.
- **Does each one have Wi-Fi?** The app reads the check the handheld wrote when it last started. Start RetroMaxxed on the handheld once if the answer is "can't tell".
- **Is the game in the same system folder on both?** The game must sit in the same folder, such as `gba`.

Fix every **No** before you try to connect. Check every **Can't tell** by hand.

## The steps to connect

The page shows two ways. Each one shows the host's steps and the guest's steps side by side.

- **The handheld's own hotspot (no router).** The steps use the words on the handheld's menu: **Host an adhoc Netplay Session** on the host, and **Connect to an adhoc Netplay Session** on the guest.
- **Through a router.** These steps come from RetroArch's guide, not from the handheld's menu. The host needs TCP port 55435 allowed, by UPnP or a port forward.

**Neither route has been tried on two real handhelds yet.** If you try them, tell the project what happened.

## Games that work

The page lists games people have reported as working, with the devices used. The list starts empty. A game is only listed when a report names the devices, and gives a link to where it was reported.

## If something is not right

- A lag, a failed connection, or a trade that does not work is normal for a first try. Try again on the same network, closer to the router or the handheld.
- Use [Ask for help safely](ask-for-help.md). Do not share passwords.

*Checked against the app's code on 2026-12-31. Not tried on a real handheld yet.*
