# 2. Change emulator settings through the handheld app

**Decided:** for the issue series that changes emulator settings. Issue: [#126](https://github.com/go2max/rk3326-studio/issues/126)

## The problem

Emulator settings (RetroArch, PPSSPP, EmulationStation) live on the handheld's Linux partition. Windows and macOS can't write that partition, so the desktop app can't change them directly.

## The choice

The desktop app writes the person's choice to `rk3326-studio/settings.conf` on the card, as `set.<id>=<value>` lines. The handheld app reads those lines at the next start, and changes only the keys the catalogue lists (`data/handheld-settings.json`). Before a value is changed, the original line is written to the undo list. Removing the handheld app puts every original back, if the setting still holds the value the app set.

Things that make it safe:

- The card can only name an id from the catalogue and one of its values. It never names a file, key or path.
- "Leave as it is" means no line, so the handheld keeps its own setting.
- A setting the person changes on the handheld after the app set it is left alone.
- A key that is missing from a file is never added. The app writes a plain note in `handheld-changes.txt` instead.
- Nothing is changed while RetroArch is running.

## Other ways, and why not

| Route | Why not (for now) |
|---|---|
| Wi-Fi remote services (the system's own "Enable Remote Services") | Needs Wi-Fi on the handheld, and the owner to know the handheld's address. Opens more than settings. Kept as a fallback for #127. |
| Helper script on the games partition, run from the handheld menu | Already used for the Tools entry. It is the route this change uses, because the Tools entry already runs there. |
| Direct access to the Linux partition from the desktop | Riskiest: the partition format differs (btrfs or ext4), and third-party drivers have corrupted it on ArkOS. Not built. |

## What isn't proven until it's tried on a handheld

- That RetroArch 32-bit and 64-bit both read the four keys we use from their config files. The tests use made-up files shaped like them.
- That RetroArch picks up the change at the next start, and that `pgrep` finds RetroArch on dArkOS while it runs.
- That the four settings have the effect their help text says.
- Each route above, on a real card, including the failures.

## How the code is arranged

- `data/handheld-settings.json`: the catalogue. Ids, names, help, files, keys and values.
- `src/core/handheld-catalogue.ts`: reads and checks the catalogue.
- `src/core/handheld.ts`: the desktop side. Writes and keeps `set.` lines.
- `handheld/payload/boot.sh`: the handheld side. The table is built from the catalogue when the app is built.
