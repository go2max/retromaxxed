# 349: Faults found on a real Mac (Move, games card, card names, second start)

**What it does.** Fixes five faults from a real run on a Mac with a 58 GB stock card (39 GB of games, about 20,000 files, one USB reader, 13 GB free):
1. "Check this computer" counts the copy step from the old card's real used space, and says when it doesn't fit, before anything starts. A folder choice is checked against its disk. The copy can also be narrowed to saves only, or to chosen consoles.
2. The Move page shows at once. The check's slow facts (size, folder space, unpacker) arrive later, each showing "Looking…".
3. "Make a games card" counts files down every folder, up to 50,000, and says why a partition isn't counted. The double full stop is gone. A card that can't be used shows only name, size and the reason.
4. A reader's generic name (MassStorageClass and the like) is replaced by the games partition label, or "Card in your reader, 58 GB". The computer's name stays in `deviceName`.
5. A second start brings the first window back when it is hidden, minimised, or closed on macOS (the app still running). It makes a window again when none is left.

**Files.**
- `src/core/computer-check.ts`: "Looking…" state, pending looks, measured copy need, plain blocked text for the copy step.
- `src/main/computer-check.ts`: `checkThisComputer` runs every look at once and reports each as it answers.
- `src/main/move.ts`, `src/main/move-state.ts`: check runs cached per card; copy choose/choice/consoles/start refuse before starting; begin uses the quick scan.
- `src/core/copy-choice.ts` (new): choice validation, engine mapping, room rule.
- `src/core/bring-over.ts`: `only` option (saves / consoles), `NO_ROOM_TEXT`.
- `src/core/file-count.ts` (new), `src/main/format.ts`, `src/renderer/src/format/FormatCardScreen.tsx`: count and words.
- `src/core/card-name.ts` (new), `src/core/drives.ts`, `src/core/types.ts`.
- `src/main/second-start.ts` (new), `src/main/index.ts`.
- Renderer: `MoveFlow.tsx`, `ComputerCheck.tsx`, `StepCopy.tsx`, `useMove.ts`, `text.ts`; `src/preload/index.ts`.

**Decisions.**
- The copy's size is the used space of the games partitions (statfs). It is never below the files' total, so it is counted as known.
- A folder without room is not kept: the choice is refused with the words, the folder stays as it was.
- Checks are polled every 400 ms while a look is pending. A fresh run starts on mount, on "Check again", and when the folder or choice changes.
- Consoles are listed as folder names from the card; the window sends names, the main process checks them against the list.
- Cards are named by the games label only when it looks like a games partition (EASYROMS, EEROMS, ROMS, GAMES).

**Why the Mac count was missing (most likely).** The old count only listed top-level names and returned nothing when any partition wasn't mounted. A handheld card's Linux partition (ext4) is never mounted on a Mac, so the whole count was "couldn't count". The new count skips unmounted partitions and names them. Not checked on a real card: the damaged `tools/PortMaster` folder is only covered by a test with a fake listing.

**Why the page waited 10 to 25 seconds (found).** `move:begin` ran a full card scan before answering, and the page showed "Getting ready…" until then. It now runs the quick scan, and the page frame shows at once.

**Tests.** `test/real-mac-copy-room.test.ts` (room, blocked words, choices, planned copy on a real temp tree, 20-second size scan does not hold the first answer), `test/real-mac-file-count.test.ts` (20,000 files, cap, unmounted partition, unreadable folder, words, card names), `test/real-mac-second-start.test.ts`. The existing `test/computer-check-look.test.ts` moved to the new inputs. Mutation: removing the first answer fails the page test.

**Not done or not tested.**
- Not run on a real Mac or a real 58 GB card. The screenshots use the practice card only.
- "Do it for me" and "Let me decide" show the same copy step; the room words show in both, but no level-specific text was made.
- The check's result is not refreshed on its own after "Check what will be copied"; the copy's own plan shows its refusal.
- Windows: no Windows run; paths are built with "/".

**If this breaks, look at.** `src/main/computer-check.ts` (`checkThisComputer`, the pending list), `src/main/move.ts` (`checkRuns`, `copy-start`, `copyRoomFor`), `src/core/file-count.ts` (`countCardFiles`), `src/core/card-name.ts`, `src/main/second-start.ts`.
