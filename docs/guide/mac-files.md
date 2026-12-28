# Hidden Mac files

A Mac leaves hidden files on a card. They are not games, but they can make games show up twice or look wrong. The app can set them aside. It does not delete anything.

*Checked against the app's code on 2026-12-28. Not tried on a real handheld yet.*

## Steps

1. Open the **Tools** tab.
2. Open **Mac leftover files**, in the **Tidy up** group.
3. Read the list. It shows each file before anything moves.
4. Apply the change, if you are happy with it.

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

Set-aside files go back if you undo the change in the **History** tab.
