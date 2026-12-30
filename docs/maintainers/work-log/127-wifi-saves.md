# 127: Copy the handheld's saves over Wi-Fi (steps 1 and 2)

**What it does.** Tools > Copy saves over Wi-Fi finds the paired handheld and copies its saves to this computer.
Look at the saves checks the handheld's host key (#32) and lists its saves; nothing is written.
Copy to this computer reads each save, checks it and keeps a copy. Stop ends the copy.

**Files.**
- `src/core/handheld-wifi-saves.ts`: the rules, the ssh link (fixed commands only), the plan, the copy, the vault folder.
- `src/core/ssh-switch.ts`: `configText` takes an optional port and user (tests only).
- `src/main/tools/handheld-wifi-saves.ts`: status, look, copy. The window gets plan ids, never paths.
- `src/renderer/src/tools/handheld-wifi-saves/`: the page. `data/help/wifi-saves.json`: help. `filling-in.md`: 2 rows.
- Tests: `test/handheld-wifi-saves.test.ts` (fake link, plus real sshd on 127.0.0.1), `…-tool.test.ts`.

**Decisions and why.**
- Pairing is checked first: the handheld's key must equal our saved known-hosts key. Otherwise one sentence, nothing listed.
- Only `find -P`, `test`, `cat`, `sha256sum` run on the handheld, paths quoted. Symlinks are never followed.
- A file is kept only if its bytes match the listed size and the handheld's SHA-256. Written to a temporary name, read back, renamed.
- Copies go in `<vault>/handheld-wifi/`, so a card's index is never touched. Objects are named by hash, never by a handheld name.
- Same save rules as card copies: empty or all-zero saves are never kept; a save under half its last copy's size does not replace it.
- Limits: 5000 listed, 500 copied per run, 4 MB per file, 256 MB per run, 300 characters per name.
- Nothing is deleted, so there is no undo: a copy changes nothing on the card or the handheld.

**Not done or not tested.**
- Not tested on a real handheld; only a local sshd on 127.0.0.1. Dropped link and Stop are tested with a fake link.
- Copies are not in the Saves tab yet; no preview or restore from them. Later #127 steps are not built.
- The real-app check shows the page and a stop sentence only. The list screen was not seen (no handheld).
- PSP save folders are copied file by file.

**Done when (issue #127, first two steps).**
| Line | State | Test |
|---|---|---|
| Handheld found, or connected by address | Met by address, host-key checked; real device still needed | `finding the paired handheld` |
| One file read over Wi-Fi | Met | `copies a save whole`; real sshd test |
| Wi-Fi off mid-copy keeps the original | Met (fake link) | `a dropped connection mid-run…` |

**If this breaks, look at…**
- `findPaired` and `copyOne` in `src/core/handheld-wifi-saves.ts`: pairing, then size and checksum checks.
- `sshLink` and `listingRefusal` there: the remote commands and which names are read.
- `pointConfigAt` in the tool: rewrites the known-hosts line and ssh config when the address changes.
