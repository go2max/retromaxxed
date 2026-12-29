# 365: what the first real cards showed (29 December 2026)

One Mac with a USB reader, one RK3326 clone (Tekko), its 58 GB stock card and two new 125 GB cards. The new cards were
made with scripts that take the same steps as the app's engine. The app itself has not written a real card's system yet.

## Speed
| | Stock card | New card 1 | New card 2 |
|---|---|---|---|
| Big files, write | 9.6 MB/s | 43.6 MB/s | 43.3 MB/s |
| Big files, read | 68.4 MB/s | 95.0 MB/s | 95.5 MB/s |
| Small files, write | 28 a second | 82 a second | 84 a second |
| Small files, read | 327 a second | 473 a second | 445 a second |

## Time per step
- System part, 7.2 GB: about 2.5 minutes to write, 1.3 minutes to read back in 4 MB pieces (over 20 minutes in 512 byte pieces).
- Tools and BIOS files, 6,866 files: 1.3 minutes, check 0.3 minutes.
- Games, 38.35 GB in 45,154 files: 27.4 minutes, check 8.2 minutes. No file was wrong.

## What it taught us
- **The handheld starts from the new card.** Without the `themes` folder its menu cuts names off and shows no highlight,
  which looks broken. A system card always gets the themes, and a filled card gets them right after the saves.
- **macOS mounts a card as soon as it has a partition table, and writes to it** (`.fseventsd` on BOOT). A check after that
  finds a difference that is no fault. `compose-write.ts` checks everything after the first MB while the table is still
  empty, and writes the table last. Keep that order.
- **Spotlight kept the stock card busy for over 10 minutes.** The never-index marker goes on right after a format.
- **The app's "Fill this card from a folder"** copied 8,909 files (171 saves) onto a test card, all byte for byte the same.

## dArkOS on this clone: prepared, not started on the device
Its screen set-up differs from the one dArkOS brings for the RG351MP, so that one would most likely stay black. The card
has dArkOS's system with the clone's own boot loader (sectors 64 to 24575), its device tree and `gameconsole-r36s.dtb`
and battery pictures, which the clone's boot loader reads from BOOT. Until it has started on the device, this is a guess.
