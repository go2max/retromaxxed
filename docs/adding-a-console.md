# Adding a console

The app's list of console folders is [`data/consoles.json`](../data/consoles.json). To add a console, edit only that file. The code reads it from [`src/core/consoles.ts`](../src/core/consoles.ts); you don't change any code.

## Steps

1. Find the folder name the system uses on the card, in its own project's files. For dArkOS and ArkOS that is the `<path>` in `Emulationstation/es_systems.cfg.*`, for example `/roms/gba/`. Write the name in lower case. A folder inside a folder is written with `/`, such as `pico-8/carts`.
2. Add one entry, next to the others in the same order:

```json
"gba": {"name": "Game Boy Advance", "extensions": [".7z", ".gb", ".gba", ".gbc", ".zip"]},
```

| Field | What to put |
| --- | --- |
| the key | The folder on the card, lower case. Letters, digits, `-`, `_`, `.`, and one `/` for a folder inside a folder. |
| `name` | The name people know the system by. |
| `extensions` | The game file endings, with the dot, such as `".zip"`. Lower case is fine. |
| `arcade` | `true` only for arcade sets whose files depend on each other (a parent set or a BIOS zip). Those are never renamed, numbered, unpacked or moved between folders. |
| `noUnpack` | `true` for programs and non-game files (ports, DOS, ScummVM). Their archives are never unpacked. |

3. For a folder that holds system files and not games (such as `bios`), add its name to the `$notGames` list instead. It is then never listed as a console, and never as "Unknown".
4. Note the source and its version in the `$comment` at the top of the file only if you add a type or folder the source gives. Don't remove a type that is already there.
5. Check the file and run the tests:

```bash
npm run typecheck
npx vitest run test/consoles.test.ts
```

A line that is the wrong shape is skipped, not fixed, so check that your console appears. `test/consoles.test.ts` has a test that adds a made-up console to a copy of the data and reads the list back, so you can see the shape it needs.

## What the app does with it

- A folder on the card that matches a key is listed with its name and game count. Its name is matched without regard to letter case.
- A folder the table doesn't know is listed as "Unknown". No tool reads it, moves it or changes it.
- Folders in `$notGames` are left out of the list.
