# How it fits together

RK3326 Studio is **two apps that work as a pair**:

| | Where it runs | What it's for | Do you need it? |
|---|---|---|---|
| **The desktop app** | Your computer | Managing the card: backups, repairs, artwork, cheats, moving to a new system, and all the set-up | Yes. Everything starts here |
| **The handheld app** | The handheld, as one entry in its Tools menu | What can only happen there: start-up volume, changing backgrounds, noticing games that drop back to the menu, play time, the leaderboard | No. Add it if you want those features |

New features join one of these two. We don't add a third app:

- **On the handheld**, new features become screens inside the handheld app. Today it has a leaderboard, a "What next?" pick, a find-a-game screen, a clean-up of the last-played counts, a status screen and a test screen. Planned: itch.io downloads. A web browser is someone else's program, so the handheld app would install and open it.
- **A phone page** for sending files would be shown by the desktop app. There'd be nothing to install on the phone.

## The card carries the messages

The two apps never talk to each other directly. They leave files for each other in one folder on the card, `rk3326-studio`.

```mermaid
flowchart LR
    A["Desktop app<br/>(your computer)"] -- "settings, pictures, badges" --> C[("The card")]
    C -- "settings, pictures, badges" --> H["Handheld app<br/>(your handheld)"]
    H -- "play time, games that dropped back" --> C
    C -- "play time, games that dropped back" --> A
```

So a change made in the app reaches the handheld at its next start, and play time reaches the app when the card is next plugged in. No Wi-Fi or account is needed.

## What needs what

| Feature | Desktop app only | Needs the handheld app |
|---|:-:|:-:|
| Backups, saves, BIOS and hardware files | ✓ | |
| Search, duplicates, artwork, cheats, logs | ✓ | |
| Moving to a new system | ✓ | |
| Ledger of repairs | ✓ | |
| Cleaning up Last Played | ✓ | Only to do it on the handheld |
| Volume at start-up | | ✓ |
| Backgrounds that change | | ✓ |
| Spotting games that drop back to the menu | Checks the files | ✓ to notice it happening |
| Leaderboard and badges | Shows them | ✓ to record play time |

## Rules that keep the two apps working together

For anyone changing the code:

1. **Each works without the other.** The desktop app never requires the handheld app. If the desktop app is never opened again, the handheld app keeps following its last settings.
2. **Put a job where it has to be.** If the computer can do it, it goes in the desktop app. The handheld app only gets what must happen on the handheld, because a mistake there is harder to undo.
3. **One writer for each file.** Every file in the card's folder is written by one app and only read by the other. The [helper guide](handheld-helper.md#what-goes-on-the-card) lists them all.
4. **Files are data, never commands.** Both sides check what they read, and ignore anything they don't understand.
5. **Files say which format they use.** The settings and status files start at `format=1`, and play records at `"v":1`. Adding something keeps the number. Changing the meaning of something needs a new number, and the app must still read the old one.
6. **The handheld app comes from the desktop app.** It isn't downloaded separately. When the one on the card is older, the desktop app says so and offers to update it.
7. **Test the join, not only the parts.** At least one test feeds what the handheld scripts really write to the desktop app's real reader.
8. **Everything can be removed.** The handheld app puts back every system file it changed. Your pictures and play records stay.

## Where to look in the code

| Folder | What it holds |
|---|---|
| `src/core` | The desktop app's engines, with no window: scanning, backups, repairs |
| `src/main` | The desktop app's own process, the only part allowed to touch drives |
| `src/renderer` | What you see. It never gets a file path from your computer |
| `src/main/tools`, `src/renderer/src/tools` | The Tools tab, one small tool per folder. See [adding a tool](adding-a-tool.md) |
| `handheld` | The handheld app |
| `data` | Facts anyone can correct without writing code: systems, screens, BIOS names, badges |
