# Code map

A short tour of the code, for someone about to change it. For what the two apps do, read [how it fits together](how-it-fits-together.md) first.

## The folders

| Folder | What lives there | Can it touch a card? |
|---|---|---|
| `src/core` | The work itself: scanning, listing, backups, repairs, the change log. Plain TypeScript with no window. Each file is easy to test on its own. | Only through functions that receive a `Drive`, and only after `checkDrive` says yes. |
| `src/main` | The desktop app's own process. It finds the cards, asks the person before any write, and runs tools (`src/main/tools/`). | Yes. This is the only part that does. |
| `src/preload` | The bridge between the two sides. It lists what the window may call (`index.ts`, `handheld-api.ts`). | No. It only passes messages. |
| `src/renderer` | The window: what the person sees (`src/renderer/src/`). | No. It never receives a path and never sends one. |
| `handheld` | The handheld app: scripts and screens copied onto the card. See [the helper guide](handheld-helper.md). | Only on the handheld, as root, through its own scripts. |
| `data` | Facts as JSON: consoles, screens, BIOS names, badges, log rules. Nothing here is code. | No. |
| `test` | Tests for the core files, plus a few that join the parts together. | Tests use made-up folders, never a real card. |

A tool usually has a file in `src/main/tools/`, a folder in `src/renderer/src/tools/`, and its work in `src/core/`. The names don't always match: `src/main/tools/tags.ts` uses `src/core/game-tags.ts`. See [adding a tool](adding-a-tool.md).

## The rules for touching a card

1. **Check the drive first.** Call `checkDrive` from `src/core/safety.ts` before anything else. It refuses anything unclear.
2. **Only the main process writes.** The window asks by id or choice. The main process works out the path again from its own list.
3. **Preview, then change.** Show what will happen, then run the change inside `context.change(...)` from `src/core/tool-types.ts`. That also holds the app's one busy flag.
4. **Move and edit through `src/core/changes.ts`.** That file keeps the undo record. Nothing is deleted.
5. **Record it.** After a change, call `context.record(...)` so it shows in the repair ledger.
6. **Check what the window sends.** Treat every argument, and every file or folder name from a card, as untrusted text.

## What the flow looks like for one tool

```
window (src/renderer/src/tools/<name>/tool.tsx)
   | sends an id and choices only
preload (src/preload/index.ts)
   |
main (src/main/tools/<name>.ts)   checks the arguments, checks the drive, asks before writing
   |
core (src/core/<name>.ts)         does the reading and the planning
   |
changes.ts                        makes the change, keeps the undo record
```

## Where to look next

- [Adding a tool](adding-a-tool.md): the four files a new tool needs.
- [Worked examples](worked-examples.md): real entries from `data/`, and how to make a pretend card for a test.
- [Run the app](run-the-app.md): how to run it from a download, without a build.
