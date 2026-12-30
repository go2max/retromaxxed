# 127: Copy the handheld's saves over Wi-Fi (steps 1 and 2)

**What it does.** Tools > Copy saves over Wi-Fi finds the paired handheld and copies its saves to this computer.
Look at the saves checks the handheld's host key (#32) and lists its saves; nothing is written.
Copy to this computer reads each save, checks it and keeps a copy. Stop ends the copy.

**Files.**
- Copy: `src/core/handheld-wifi-saves.ts` (rules, ssh link, plan, copy), `src/main/tools/handheld-wifi-saves.ts`, its page.
- `src/core/ssh-switch.ts`: `configText` takes an optional port and user (tests only).
- Saves tab and put-back: `src/core/wifi-copies.ts`, `save-restore.ts` (`planWifiPut`), `main/saves.ts`, `Saves.tsx`.
- No-card list: `src/main/tools/wifi-copies.ts`, `tools/wifi-copies/tool.tsx`, `tools.ts` (`cardless`), `App.tsx`.
- Tests: `test/handheld-wifi-saves*.test.ts` (real sshd on 127.0.0.1), `test/wifi-copies*.test.ts`. Help and fill-in rows added.

**Decisions and why.**
- Pairing is checked first: the handheld's key must equal our saved known-hosts key. Otherwise one sentence, nothing listed.
- Only `find -P`, `test`, `cat`, `sha256sum` run on the handheld, paths quoted. Symlinks are never followed.
- A file is kept only if its bytes match the listed size and the handheld's SHA-256. Written to a temporary name, read back, renamed.
- Copies go in `<vault>/handheld-wifi/`, so a card's index is never touched. Objects are named by hash, never by a handheld name.
- Same save rules as card copies: empty saves are never kept; a save under half its last copy's size does not replace it.
- Limits: 5000 listed, 500 copied per run, 4 MB per file, 256 MB per run, 300 characters.
- Nothing is deleted. A put-back goes through the normal Undo; copying changes no card.

**Not done or not tested.**
- Not tested on a real handheld: a local sshd only. Dropped link and Stop use a fake link.
- A "likely" copy (only the name fits) is listed but never put back.
- Pictures: Saves tab (two copies) at 1080 light and 640 dark. No-card list not pictured with copies.
- PSP save folders are copied file by file.

**Done when (issue #127, first two steps).**
| Line | State | Test |
|---|---|---|
| Handheld found, or by address | Met by address; real device needed | `finding the paired handheld` |
| One file read over Wi-Fi | Met | `copies a save whole`; sshd test |
| Wi-Fi off mid-copy keeps original | Met (fake link) | `a dropped connection…` |

**If this breaks, look at…**
- `findPaired` and `copyOne` in `src/core/handheld-wifi-saves.ts`: pairing, then size and checksum checks.
- `sshLink`, `listingRefusal`: remote commands and which names are read. `pointConfigAt` (tool): address changes.
- `matchOf` and `planWifiPut`: which copy is "same", and the checks before a put-back.
