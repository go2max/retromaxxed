# Wi-Fi on the handheld

The handheld needs your Wi-Fi name and password to connect. The app can write them to a small file on your card. The handheld reads that file when it starts.

## First, check whether the handheld has Wi-Fi

1. Open the **Handheld** tab with your card in.
2. Look at **Wi-Fi on this handheld**. The app shows one of these:
- **Wi-Fi ready**: the handheld has Wi-Fi built in.
- **Wi-Fi ready (USB adapter)**: a USB Wi-Fi adapter was found when it started.
- **No Wi-Fi**: nothing was found when it started. A USB adapter can be plugged in later.
- **Not checked yet**, or **Couldn't read the check**: the app cannot say. That is not the same as no Wi-Fi.

The answer is from the handheld's last start. If the card is older than that start, the app says so.

## Read this first

- The password is readable on the card until the handheld has used the file. Anyone who reads the card can read it. Only use a card you trust.
- If the card has no **tools** folder yet, the app says so. Start the handheld once with this card first, then write the file.

## Write the Wi-Fi file

1. Open the **Tools** tab, then **Wi-Fi for the handheld**.
2. Type your network name under **Network name**.
3. Type your password under **Password**. Press **Show** to see what you typed, and **Hide** to hide it again.
4. To fill in only the network name from this computer, press **Use this computer's network name**. Then type the password yourself.
5. Press **Preview before writing**. Read it.
6. Press **Write the file to this card**.

The app writes one file, `tools/wifikeyfile.txt`, in the tools folder of your card. The password is not kept in the app after it is written. Nothing is kept on this computer.

## Use this computer's Wi-Fi

Press **Use this computer's Wi-Fi** to take the password this computer already has for its network. It is read only when you press, and a Mac shows its own password window first; if you say no, nothing changes.
Not tried on a real Mac or Windows PC yet.

## What you will see

- The app says the file is **Waiting**. That means it is on the card, and the handheld has not used it yet.
- If the handheld refused the file, the app says so. The file is then renamed to `wifikeyfile.txt.nogood`. Check the name and password, then write the file again.

## Undo

Open the **History** tab. You can undo the write there. The app puts back the earlier state.

## If it does not connect

- Check the name and password. They are case-sensitive, and the app does not check them against your Wi-Fi.
- Check that the handheld is near the router.
- Check the **Wi-Fi on this handheld** answer. **No Wi-Fi** means a USB adapter is needed.
- Use [Ask for help safely](ask-for-help.md). Never share your password.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet. We have not yet confirmed that the handheld reads this file.*
