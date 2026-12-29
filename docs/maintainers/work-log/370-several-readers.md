# Work log: several card readers at once (#370), part 1 of 3

**Status:** part 1 only. The lock exists and is tested. Nothing uses it yet, so the app still runs one job at a time.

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

## Not done (parts 2 and 3)
- The busy flag and flash lock are still in place; part 2 replaces them at each row above.
- Per-tool state (`running` in `src/main/tools.ts`, plans in `src/main/tools/*.ts`) is still per tool.
- Window per-card line, quit message, card hold (part 3). No test runs two real fills yet.

## Decisions
- Shared things are always exclusive, even readers. A claim with no card and no shared thing is refused.

## If this breaks, look at
`clashes()` in `src/core/card-locks.ts`. The table test in `test/card-locks.test.ts` covers each pair of modes on one card and on two cards. Removing the write check there makes six tests fail.
