# Let this computer connect to the handheld

This is not in the desktop app yet. Only the handheld's side is written, and it has not been tried on a real handheld.

*Checked against the app's code on 2026-12-29. Not tried on a real handheld yet.*

## What is written

The handheld can be set to accept a secure key from one computer. Then your computer can connect to it over the network, without a password. The app's rules for this are in `src/core/ssh-access.ts`.

When it is set up, the handheld:

- adds the computer's key for its user, **ark**;
- turns off password login and root login;
- tests its own settings before it uses them, and takes everything back if the test fails;
- writes an answer file on your card, with its address and port.

## What you can do today

Nothing in the app asks the handheld to allow a computer yet. Use the [Wi-Fi page](wifi-handheld.md) to get the handheld online first.

## What is not known yet

- Whether the handheld's firmware uses the settings the way we expect.
- Whether a real handheld's host key is unique. Two handhelds may share one.
- How the handheld's clock affects "until a date".
