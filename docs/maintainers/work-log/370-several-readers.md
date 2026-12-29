# Work log: several card readers at once (#370), part 1 of 3

**Status:** all three parts. Card pages stay mounted (hidden) while a tool is open or a job runs; the sidebar shows each card's job; a busy refusal names the card in the way and opens it. Walked in the real app with made cards (see Not done for what was not walked).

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
- Walked in the real app (xvfb, made cards, stubbed folder picker and question): two fills running, A stopped, B finished, results on return, the cross-card refusal with Open that card, the quit question naming both cards, and the running pictures.
- Not walked: a card pulled while its page is open (the "taken out" notice), and a card swapped for another in the same reader. Both have code and no walk.
- Two cards on one USB connection: not shown. Drive data has no hub or connection path, so it can't be told honestly.
- `test/handheld-tester.test.ts` fails here (16 tests): this machine's `rm` is a guard. Same on base.
