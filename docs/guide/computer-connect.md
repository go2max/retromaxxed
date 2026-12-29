# Let this computer connect to the handheld

This lets your computer open a terminal on the handheld, using a secret key on your computer instead of a password. Most people do not need it. Turn it on only if you know why you want it.

*Checked against the app's code on 2026-12-29. Not tried on a real handheld yet.*

**A fix is on the way in the next version of our handheld app, 0.3.0.** Until it is out, treat this page as written from the code only.

## Before you start

- The handheld app must be on the card. If it is not, the tool offers **Yes, add it**, **See it on GitHub** and **Not now**. Read [Our small app on the handheld](handheld-app.md) first.
- Use a network you trust. See the warnings below.

## Turn it on

1. Open the **Tools** tab, then **Let this computer connect**, in the **Handheld** group.
2. Read the list under **Before you turn this on**:
- This computer can then do anything on the handheld. The user **ark** has full rights.
- Anyone who can use this computer's account can use it too.
- Logging in with a password stops while it is on.
- Other keys on the handheld keep working.
- Only use it on a network you trust.
3. Press **Turn on**. Tick the box that says "I understand, and I want this computer to connect", then press **Turn on** again.
4. The handheld turns SSH on at its next start. The app says **Asked to turn on. Waiting for the handheld to start.**

## Check the connection

1. Under **Check the connection**, leave the address empty, or type the handheld's address.
2. Press **Check the connection**.
3. Compare the code the app shows with the one in **Status** on the handheld. Go on only if they are the same. If the handheld's host key has changed, the app says so.
4. To connect, copy the **Command for a terminal** with **Copy**, and paste it into a terminal on your computer.

## Turn it off, or forget this computer

- **Turn off**: SSH stops at the handheld's next start.
- **Forget this computer's key**: deletes this computer's key and its saved record. The handheld keeps the old key until SSH is turned off there and it has started once.

## Not tried yet

Nothing here has been tried on a real handheld. The rules are tested with fake parts only.
