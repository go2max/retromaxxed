# 127: Send games to the handheld over Wi-Fi

**What it does.** Tools > Saves and games over Wi-Fi > Send games. Finds the paired handheld, shows the free room of its two games folders, takes the games the person picks, and shows what goes where, what is refused and why. Send sends exactly that list. Each file goes first to a hidden name, is checked with SHA-256 on the handheld, and only then put in place. Nothing is replaced. A game sheet and its files show only when all are there. Each send is kept in the vault (`handheld-wifi/sends/`) and gets one history entry.

**Files.**
- Core: `src/core/handheld-wifi-games.ts` (names, room, listings, the ssh link, staging, placing, cleanup, the record).
- Main: `src/main/handheld-wifi-send.ts` (four steps; joins the core to the pairing, the card check and the import plan). `src/main/tools/handheld-wifi-saves.ts` (title now "Saves and games over Wi-Fi"; adds the actions).
- Exports only, no change in behaviour: `src/core/handheld-wifi-saves.ts` (`sshStream`), `src/main/tools/game-importer.ts` (`completeFor`, `COMPLETE_KINDS`).
- Window: `games-part.tsx` (second part), `size-words.ts`, `tool.tsx` (two-part switch).
- Tests: `test/handheld-wifi-games.test.ts`, `test/handheld-wifi-games-tool.test.ts`, fake in `test/handheld-games-fake.ts`.
- Help: new job in `data/help/wifi-saves.json`. Fill-in row in `docs/maintainers/filling-in.md`.

**Decisions and why.**
- Every file is staged and checked before anything is placed; the sheet is placed last. So a drop leaves no visible half game.
- Placing uses `mv -n` after an existence check, and `ln` never replaces. One name already there is left out; a set with a failed file is taken back whole.
- A console is asked when more than one uses the file type; never guessed. A folder is preselected only when it is the only one there.
- The send checks the handheld again and refuses if the list changed since the preview.
- Our temporary names have one shape, `.send-<8 hex>.tmp`. The next run removes only those.
- No undo over Wi-Fi: History covers the card only. A sent game is removed on the handheld by hand.

**Not done or not tested.**
- Not run on a real handheld: fake handheld plus a real sshd on 127.0.0.1. Wi-Fi speed not measured.
- Pictures are of the part alone, in a harness with sample data (headless Chrome). The running app needs a paired handheld to show a list.
- No remove action. The "default password" line is not in this step.

**Pull request text (not opened, per the owner's rule).** What: games send, as above. Tested: the test names below. Not tested: real handheld.

| "Done when" line | State | Test |
|---|---|---|
| Handheld found, or by address | Met by address (saves step); real device needed | saves tests, `finding the paired handheld` |
| One file read/changed/restored over Wi-Fi | One file sent: met. Setting: not in this step | `the real ssh link and a local sshd` |
| Wi-Fi off mid-copy keeps the original | Met for sends (fake link and local sshd). Real drop: device | `a drop while sending leaves no visible file…` |
| Warn while default password is used | Not in this step | — |
| Flashing not offered over Wi-Fi | Met: no flashing action | — |

For the device checklist #305 (not edited here): find the handheld with remote services on; drop Wi-Fi during a send and check the games folder.

**If this breaks, look at…** `sendFiles` (staging, sheet order, rollback) and `sshGames` (`set -C`, the `mv -n` guard) in the core; `send` in `handheld-wifi-send.ts` (the same-list check); `planFor` for what goes where.
