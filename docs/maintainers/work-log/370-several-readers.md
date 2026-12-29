# Work log: several card readers at once (#370), part 1 of 3

**Status:** parts 1 and 2 (a, b) done. Tools run per card (see `370-several-readers-state.md`). Still whole-app: formats, moves, saves copy, handheld writes, guided set-up, backup. Part 3 (window line per card, card hold) not done.

## What it does
`src/core/card-locks.ts` is a pure lock. A job claims what it uses, all at once or nothing:
- cards by drive id, as `read` or `write`. Several readers of one card are fine. A writer is alone on its card.
- named shared things (for example `backup-place`, `vault:<cardId>`). Same name clashes.
- `wholeApp`, which clashes with every other claim. This is the old single busy flag.

A claim names its job in plain words and says which card it is on, so the window can say "Fill the travel card is running". Release is safe to call twice. Nothing waits, so no deadlock.

Files: `src/core/card-locks.ts`, `test/card-locks.test.ts` (19 tests).

## Existing claims, from the code (what part 2 replaces)

| Where | Job | Cards read / written | Shared things changed |
|---|---|---|---|
| `src/core/tool-change.ts` (via `ctx.change` in `src/main/tools.ts`) | Every tool that changes a card (about 35 files in `src/main/tools/`) | Write: the tool's card | Its vault ledger (`record`); the computer's written log (`flushWrittenLog`) |
| `src/main/backup-place.ts` (lines 247, 300) | Backup place copy and remove-old | Read: the card being copied. Write: the backup place | `backup-place` |
| `src/main/format.ts` (line 128) | Format a games card | Write: the card. Read: the system card | Vault of the card |
| `src/main/move.ts` (615, 1103, 1361) | Move to a new system, copy, start over | Read: old card. Write: new card | Vault of both cards |
| `src/main/new-cards.ts` (349) | Guided set-up | Read: old system card. Write: system and games card | Vault of both cards, saved steps in app data |
| `src/main/saves.ts` (134) | Saves copy and put back | Read: card (copy). Write: card (put back) | Saves vault of the card |
| `src/main/handheld.ts` (80) | Handheld helper, Play, Last Played, ledger | Write: the card | Vault of the card |
| `src/core/changes.ts` (225) | Apply or undo a change plan | Write: the card named in the plan | Vault (history) |
| `src/core/os-image.ts` (623) | Unpack an image (its own flag, not the app's) | None (temp folder) | None |
| `src/core/flash/lock.ts` | Write a card image (flash) | Write: target card. Read: source card | Whole app today (`assertNoFlash`) |
| `src/main/index.ts` (`setSystemCheckAllowed`) | Computer's own card checks (diskutil, chkdsk) | Read: any card | None |

## Not done
- Part 3: the window's per-card line and card hold. Tool progress is per card; the sidebar doesn't show it yet.
- Real fill tool run twice at once is not driven end to end: the test uses the same claim and gate on real files.
- `test/handheld-tester.test.ts` fails here (16 tests): this machine's `rm` is a guard. Same on the base branch.

## Decisions
- Shared things are always exclusive, even readers. A claim with no card and no shared thing is refused.

## If this breaks, look at
`clashes()` in `src/core/card-locks.ts`. The table test in `test/card-locks.test.ts` covers each pair of modes on one card and on two cards. Removing the write check there makes six tests fail.
