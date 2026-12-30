# Ask for help safely

When you ask for help, share only what helps. Never share games, BIOS files, saves, or a password.

## Option 1: copy a short card report

At the top of the card's page, press **Copy card report**. The app copies a short report to paste. It has no game names and no personal details. Use this for a quick question.

## Option 2: make a help bundle

1. Open the **Tools** tab, then **Make a help bundle**.
2. Read each file the app lists. Untick any you do not want to share.
3. Save the zip to a folder you choose.
4. Open the zip and read it before you share it.

Nothing is sent anywhere. The app only saves the zip on your computer.

### What the bundle can hold

- The card report.
- The start-up file, `boot.ini`.
- The names and fingerprints of the start-up files it loads. A fingerprint is a short code that identifies one exact file.
- Cleaned log files.

### What is never in the bundle

- Games, BIOS files, saves, Wi-Fi key files, and network folders.

### What the app removes

Any line with a private word, such as Wi-Fi, password, token, serial, email, IP address, MAC address or user name, is left out and marked. Other lines have their values and addresses removed.

The app removes these by pattern. A secret split across lines with no key word can still get through. Read the zip before you share it.

## Where to ask

Post in the [device report form](https://github.com/go2max/rk3326-studio/issues/new?template=device-report.yml) on GitHub, and attach the card report or the zip you checked. Do not attach a game or a BIOS file.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*
