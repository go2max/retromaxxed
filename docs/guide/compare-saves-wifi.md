# Compare a handheld's saves with this computer

This shows, for each save, which side changed since the two were last the same: the handheld or this computer. You can then copy a newer save from the handheld to this computer, or put a newer save from this computer on the handheld. Nothing changes until you press one **Yes**.

## Before you start

- Your handheld and your computer must be on the same network, and the handheld must be switched on. Close any game on the handheld first.
- Copy the saves once with [Copy a handheld's saves over Wi-Fi](copy-saves-wifi.md). The app needs that first copy to know what both sides had in common.
- Turn on the connection first. See [Let this computer connect to the handheld](computer-connect.md).

## Steps

1. Open the **Tools** tab, then **Saves and games over Wi-Fi**, in the **Handheld** group. Choose **Compare saves**.
2. Leave **Handheld address (optional)** empty, or type the handheld's address. Tick **Include save states** only if you want them too. They are left out otherwise.
3. Press **Compare the saves**. The app reads the handheld and writes nothing.
4. Read the preview. Each save is in one of the four groups below.
5. Press **Yes, make these changes** only when you are happy. **Cancel** goes back, and changes nothing.

## The four groups

- **The same on both sides:** only counted.
- **Newer on the handheld:** copied to this computer.
- **Newer on this computer:** put on the handheld. The handheld's save is kept on this computer first.
- **Changed on both sides:** waits for you. Choose **Keep the handheld’s save** or **Keep this computer’s save** for each one. Nothing is chosen for you, and a save with no choice is left alone.

## What the app checks

- It compares the contents of each save, not the dates. A handheld with a wrong clock gives the same answers.
- Before a save is put on the handheld, the handheld is checked for a running game. If a game is running, or the app cannot tell, that save is not put. Copies still work.
- The handheld's save is copied to this computer first, and checked. Only then is the new save written, under a temporary name, checked, and renamed into place. A dropped connection leaves either the old save or the new one. Never half of one.
- If the handheld's save changes after the preview, it is not replaced.

## Undo

Under **Put a save back**, the most recent puts are listed. **Undo** puts the kept save back, using the same checks. It does not happen while a game is running, and it does not happen if the save on the handheld changed since that put. Nothing is deleted, so the kept saves stay on this computer.

## If something is not right

- A save marked as **could not be checked on the handheld** is not known to be right. Compare again, and look at it on the handheld before anything else.
- Use [Ask for help safely](ask-for-help.md). Never share your password.

## Not tried yet

This has been tested with a test SSH service on one computer, and with a fake handheld for each step of a put, not with a real handheld on a real network.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*
