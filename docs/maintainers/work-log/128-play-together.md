# 128 Play together (Handheld group)

**What it does.** One page, Tools, Play together. You pick a second card in another reader and a game on this card. It then checks four things and shows the steps for connecting: host and guest side by side, for the handheld's own hotspot and for a router. It only reads. It copies no game and changes nothing on either card.

**Files.**
- `src/core/play-together.ts`: the four checks (game file, emulator and version, Wi-Fi, system folder). Each gives yes, no or can't tell. Pure.
- `src/core/play-together-card.ts`: reads the two cards: lists games by system folder and file name (capped at 10,000), hashes the chosen file, reads the Wi-Fi check.
- `src/core/play-together-steps.ts`: the steps, with the menu words dArkOS shows.
- `src/core/play-together-games.ts` and `data/play-together.json`: the reported games list. It starts empty.
- `src/core/emulator-file.ts`, `src/core/play-together-remote.ts`: the emulator list and a connected handheld read over SSH.
- `src/main/tools/play-together.ts`: the actions `cards`, `games`, `readiness`. Choices from the window are checked; no paths go out.
- `src/renderer/src/tools/play-together/` (tool.tsx, css): the page.
- `docs/maintainers/netplay-findings.md`: what dArkOS and RetroArch do. Also the guide page, help entries and a `filling-in.md` row.
- Tests: `test/play-together.test.ts`, `test/play-together-games.test.ts`, `test/play-together-card.test.ts`. Walk: `scripts/walk/play-together.mjs`.

**Decisions and why.**
- The cards do not hold the emulator or its version, so that line is always "can't tell" for now. It is never shown as yes.
- "System the same" means the game sits in the same system folder on both cards.
- Wi-Fi comes from the handheld's own check file, and only when the handheld's last start is newer than it (as `wifi-check.ts` already says). Without that, it is "can't tell". The Wi-Fi light itself is not read.
- The emulator list is written by the handheld (boot script `emulators`, also run by Facts). Its core list is a guess until checked on a handheld: dArkOS's netplay.sh takes the core from the menu.
- The second side can be a handheld over the existing SSH pairing (same checks and time limits as the Wi-Fi saves tool).
- The second card is listed with the same safety test as the window's card list, plus test cards in test builds.
- The router route is marked "from the RetroArch guide only", because dArkOS's scripts have no router route.
- No game is copied: the page says so where a game is missing.

**Not built.** Two handhelds at once: this computer keeps one SSH pairing, so only one handheld can be the second side (the first is always this card). Any game in the reported list.

**Tested.** Unit tests for each comparison, the card reader (same, different, missing, folder in place of file, Stop, 10,000 games, bad names) and the games list. One check was broken on purpose and a test failed. The walk presses the page with two made-up cards: same game Yes, emulator can't tell, Wi-Fi Yes, different game No, both routes, empty list, both cards unchanged. House tests run. tsc and the build run.

**Not tested.** Anything on two real handhelds. The hotspot and router steps. Lag. Whether the dArkOS menu words match the real screen. See the checklist for real devices, #305.

**If this breaks, look at** `compareGame` and `hashGame` first (a wrong yes or no), then `otherCard` in the tool (the second card not listed), then the walk's pictures in its run folder.

## Text for the pull request (not opened; the coordinator tests branches together)

| Done when | Status | Test |
|---|---|---|
| Two handhelds start a two-player game by following only the app's steps | needs a real device (#305) | none |
| A mismatched game file or emulator is caught before anyone tries to connect | game file: met. emulator: not met, the app cannot read it yet | `play-together.test.ts` "different checksum"; walk "a different game file shows No" |
| The hotspot route works with no router | needs a real device (#305) | none |
| Afterwards, both handhelds start games normally with multiplayer off | needs a real device (#305). The page changes nothing | walk "card A/B unchanged" |
| The tested games list names the devices, system and adapters used | met for the format; the list is empty | `play-together-games.test.ts` |
