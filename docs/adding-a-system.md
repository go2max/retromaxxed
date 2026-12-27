# Adding a maintained system

The app keeps its list of maintained systems in [`data/systems.json`](../data/systems.json). The code that reads it is [`src/core/systems.ts`](../src/core/systems.ts). The list is used to suggest a system for a card, and to say what each project's own pages say about a board.

Only add a system whose project publishes its pages in the open. Record what the pages say. Don't upgrade a status, and don't fill in a hash the project doesn't publish.

## Steps

1. **Read the project's own pages.** Its README, its installation guide, and the page that lists supported boards or devices. Save the pages you rely on, so the next person can check them.
2. **Add an entry to `systems` in `data/systems.json`.** Copy an existing entry and change it. Fields:

| Field | What to put |
| --- | --- |
| `id` | A short lower-case name, unique in the list, such as `darkosre`. |
| `name` | The name people know the project by. |
| `summary` | One sentence on what the system is and who makes it. |
| `releases` | The project's release page (the place its images are published). |
| `guide` | The installation guide. |
| `publishedHash` | `{ "kind": "sha1" \| "sha256", "of": "image" \| "download" }` when the project publishes a hash, or `null` when it publishes none. `of` says whether the hash is of the `.img` (`image`) or of the download (`download`). |
| `minCardBytes` | The smallest card the project says it needs, in bytes. When it names none, use the smallest figure another project gives, and say so in `warnings`. |
| `warnings` | Plain sentences, one per point. Include what the project says about flashing tools, the charger, a second card, and any hardware caution. Quote the project's rule, not your own. |
| `boards` | The boards the project lists (see below). Use `[]` when it lists none. |
| `sources` | `{ "title", "url" }` for each page you used. |
| `checked` | The date you read the pages, as `YYYY-MM-DD`. |

3. **Boards.** Write each board as the project prints it, such as `R36S-V21 2024-12-18 2551`. Matching ignores case, hyphens, underscores and repeated spaces, so `R36S Plus-V20` and `R36S-Plus-V20` are the same board.
   - `group`: `original` (genuine R36S-family), `clone`, or `soy-sauce`.
   - `status`: copy the project's own word.
     - `tested`: the project shows it as completed, or tested by a named tester.
     - `beta`: the project shows it as in beta testing.
     - `untested`: the project says untested, **or** the project lists the board without any status. In the second case, add a warning saying the project gives no status.
   - A project that lists devices by name rather than by circuit-board ID (arkos4clone, for example) gets `"boards": []`, and a warning says so.
4. **Run the checks.**

```bash
npm run typecheck
npx vitest run test/systems.test.ts
```

`test/systems.test.ts` checks the shape of every entry, and that the four shipped systems are present. If you add a system, add its expectations there: the number of boards, any status you rely on, and the warnings the project gives.

## Rules the code keeps

- Entries with the wrong shape are skipped, not fixed. Check the test output: a skipped entry means a missing system.
- `suggestSystems` returns nothing for a card whose chip isn't an RK3326. With a board known, it lists each system that has that board, tested first, then beta, then untested. With the board unknown, it lists systems with boards in the likely group, marked as not confirmed. It never says "recommended".
- The app never upgrades or invents a status, and never hashes a download to fill in `publishedHash`.

## Where the other facts come from

- The four shipped systems and their sources are in `data/systems.json`. The date they were checked is in each entry.
- The start-up partition layout the app copies from (`dtb/<group>/<board>/`, `dtb/images/<size>/`, and `dtb/r36_devices.ini`) is described in `src/core/models.ts`. arkos4clone's `consoles/<device>/` layout is listed but not copied yet, because its kernel and logo need a choice by hand.
