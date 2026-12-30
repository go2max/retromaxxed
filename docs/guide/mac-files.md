# Hidden Mac files

A Mac leaves hidden files on a card when it copies games to it. They are not games, but they can make a game show up twice on the handheld. The app can set them aside. It never deletes them.

## Set them aside now

1. Open the **Tools** tab, then the **Mac leftover files** tool in the **Tidy up** group.
2. Press **Look for Mac leftover files**. The app only looks. Nothing is changed.
3. Read the list. It shows the folders macOS made and what is left alone.
4. Press **Preview setting aside** with the number of files shown.
5. Read the preview. Press **Set aside these** only if you are happy. Press **Back** to go back without a change.

The files are moved into the card's `.rk3326-studio` folder. History can put them back.

## Clear them when you eject

Under **Clearing Mac leftover files**, choose what happens each time the card is used or ejected:

- **Ask me first**: the app asks once, calmly, when it finds files. This is the default.
- **Clear them every time**: the app sets the files aside before it ejects the card.
- **Never clear them**: nothing is set aside automatically.

Clearing at eject only deletes Mac leftover files that pass the same checks as above.

## What gets set aside

- Files starting with `._` that carry the Mac marker.
- `.DS_Store` files.
- The files inside a `__MACOSX` folder. The folder stays.

## What is only reported

- `.Spotlight-V100`, `.Trashes`, `.fseventsd` and `.TemporaryItems`. The app lists these and leaves them alone.

## What is left alone

- A file starting with `._` that does not carry the Mac marker. The app treats it as a real file.
- Saves, game lists, BIOS files, themes, and the app's own folder.

## Undo

Open the **History** tab and undo the change. The files go back.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*
