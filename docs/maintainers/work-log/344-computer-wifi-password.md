# 344: Use this computer's Wi-Fi

## What it does
- In the Wi-Fi tool, **Use this computer's Wi-Fi** reads the password this computer already has for its network. Only on the button press, every time.
- It finds the network name here. If it can't, the screen offers the kept network names to choose from (names only).
- One sentence is shown while it reads. On a Mac, macOS shows its own password window first. A refusal changes nothing.
- The password goes to the main process only. The window gets the name and a random token. Writing the card uses the token.
- The tick "Keep this network on this computer" works as before. Without the tick, nothing is kept.

## Files
- `src/core/computer-password.ts`: the three readers, the strict Windows parser, the nmcli unescape, and `PendingPasswords` (memory only, 10 minutes, one slot).
- `src/main/tools/wifi-file.ts`: action `fromComputer`; `write` and `check` accept `computerToken`.
- `src/renderer/src/tools/wifi-file/tool.tsx`: the button, the one sentence, the kept-name chooser, "Filled in from this computer".
- `test/computer-password.test.ts`: 23 tests. Fake programs run through the real child-process runner.
- `data/help/jobs-a.json` (the Wi-Fi help entry), `docs/guide/wifi-handheld.md` (a new section).

## Decisions
- Programs run with argument arrays, no shell. A name starting with a dash is refused, so no program reads it as an option.
- Windows: `netsh` output is translated, so the reader finds the security block by layout. The one section whose first line names an authentication method (WPA2, Open...) is used. Any doubt is "unsure".
- Linux reads the password by connection name. The name from `iwgetid` is the network name, and a connection with another name gives "not found".
- Company (802.1X) and open networks get their own plain sentence. Nothing is read from them.
- The password is held in memory only, for the write that follows. It is dropped after the write or after 10 minutes.

## Tested
- Fake programs for macOS, Windows and Linux: found, refused, not found, no newline, output too big, time-out, odd names (accents, emoji, leading dash, quotes), translated Windows output, enterprise and open profiles.
- No password in any answer, log, history entry or argument. A leak and a broken parser check, both on purpose, were each caught by tests, then removed.
- House tests, tsc, build. Screenshots light 1080 and dark 640 (no key store under the virtual display, so the kept list was empty).

## Not done / not tested
- Not tried on a real Mac or Windows PC. Not checked: which macOS versions hide the network name (the app already says "hidden" and asks for the name), and whether the macOS `security` exit codes (44 not found, 128 cancelled) match a real Mac.
- Windows: the French output is a made-up sample. Other languages are not checked.
- A macOS password made of non-printable bytes is printed as hex. Not handled: it would be taken as text.
- No real password was read on this machine.

## If this breaks, look at
- Button does nothing or says "Couldn't read": `readComputerPassword` in `src/core/computer-password.ts`.
- Windows says "Couldn't tell": `parseWindowsProfile` (the layout rule).
- Password reached the window: `fromComputer`, `credentialsFrom` in `src/main/tools/wifi-file.ts`.
- "No longer here" after a press: `PendingPasswords` (the token is one slot and expires after 10 minutes).
