# Store games as zip files to save room

Some cartridge games can be stored as a `.zip` file. A zip file is smaller, so the card has more room. The app can zip games for you when it adds them from this computer. It only does this for consoles whose game list accepts `.zip` files for cartridge games.

## Steps

1. Open the **Games** tab, and drop the games on **Drop games here**, as on [Add games from this computer](add-games.md). Or open the **Tools** tab and use **Add games**.
2. Read the list. It shows the games for each console.
3. Read the **Save room** box. It lists each console that can store games as zip files.
4. Tick the box that says Store the games as .zip, one for each console you want.
5. Read the measured saving. It is shown per console. It is a measurement, not a promise.
6. Press **Add games**, as usual.

## What the app checks

- Each game is zipped on your computer. The zip holds one file with the same name as the game, so the emulator and its saves still match.
- The zip is unpacked again and compared with the original, byte by byte. Only then does the game count as stored.
- If a zip saves less than 10 %, the app keeps the original file.
- The copy to the card is read back and checked. It is one change, so you can undo it in the **History** tab.

## If scanners warn about a game file

The app does not copy a file that scanners warn about, at first. Press **Copy anyway** on its row to copy that one file in this plan only, and press it again to take the choice back. A warning can be a false alarm, so do it only when you know where the file is from.

## Put a zipped game back to a plain file

Use the **Unpack zipped games** tool, in the **Games** group. Changes it makes are listed in the **History** tab.

## Before you start

- Check the emulator on your handheld can start a zipped game for that console. The app does not check this for you. Test one game first.
- Keep a copy of the games you care about until you have tried them.

## Not tried yet

This has not been tried on a real handheld.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*
