# The list of problems on a card

The app can read your card and give you one list of what is wrong with it, worst first. Each problem has one line about what to do, and a button to the tool that helps.

*The list only reads. Nothing on the card is changed.*

## Steps

1. Put the card in your computer.
2. Open the **Tools** tab, then **Check a new handheld's card**, in the **Check and repair** group.
3. Press **Look for problems**.
4. Read the list. Start at the top, because the worst come first.
5. Press the button beside a problem to open the tool that helps. Press **Look again** to check again.

## What the list checks

The problems are shown in this order:

1. **Card file list**: the card may lose or hide some of its files. Make a full backup first.
2. **Damaged files**: some files are shorter than their header says, or are not what their name says.
3. **Shut-down**: the card was not closed properly last time. Most likely the handheld was switched off while it was on.
4. **Clock**: the handheld's clock or time zone is not the same as this computer's. Dates on saves and games can be wrong.
5. **Duplicate games**: the same game more than once. See [One copy of each game](one-copy-per-game.md).
6. **Mac leftovers**: hidden files a Mac left behind. See [Hidden Mac files](mac-files.md).
7. **Save settings**: in-game saves are only written to the card when the game closes. If the handheld stops suddenly, that progress can be lost.
8. **Files worth a look**: files that may be damaged. They are not certainly broken.

The clock and the save settings come from the handheld app's report on the card. They are only in the list if the handheld app has been run on the handheld. See [Our small app on the handheld](handheld-app.md).

## Things the app could not check

If a check could not run, the list says so under **Couldn't check**, with how many. Those are not problems, and they are not fine either. Look at them yourself, or try again.

If the list says "Nothing found in what could be read.", it means nothing was found in the parts it could read. It does not mean the card is fine.

## Not tried yet

This list has been built and tested with made-up cards. It has not been tried on a real stock card.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*
