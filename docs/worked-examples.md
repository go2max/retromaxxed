# Worked examples

These show the three most common changes, using real entries from the repository. Each one ends with a test you can run on your own computer.

Before you start, set the project up once (see [Code setup in CONTRIBUTING](../CONTRIBUTING.md#code-setup)):

```bash
npm install
```

To run one test file while you work:

```bash
npx vitest run test/artwork.test.ts
```

Before you open a pull request, run every check:

```bash
npm run check
```

That runs `npm run typecheck`, `npm test` and `npm run build`, the same checks GitHub runs.

## Example 1: add a console folder

The folder list is [`data/consoles.json`](../data/consoles.json). This is the real entry for 3DO:

```json
"3do": {"name": "3DO", "extensions": [".bin", ".chd", ".cue", ".iso"]},
```

- The key (`3do`) is the folder name on the card. Use lower case.
- `name` is what people see in the app.
- `extensions` lists the game file endings, lower case, with the dot.
- Add `"arcade": true` only if the games need other files beside them to run. Otherwise leave it out.

Keep the commas right: one after each entry, except the last. The file is read by `readTable` in `src/core/consoles.ts`. An entry without a `name` or an `extensions` list is skipped without a message, so check that your entry shows up in the app.

**Test it.** Add a case to an existing test file, such as `test/artwork.test.ts`, that calls `consoleInfo('<your-folder>')` and checks the name and extensions. Run that file with `npx vitest run`.

## Example 2: add a screen (a DTB hash)

A DTB is the file that describes a handheld's hardware. The screen's start-up commands are kept inside it as a value called the panel-init sequence. The app identifies a screen by the SHA-256 of that value, which is the same on every system that uses the screen.

The entries are in [`data/screens.json`](../data/screens.json). Each key is 64 lower-case hex characters, and each entry looks like this (the first real one in the file):

```json
"972f614858caa119329cffdafc07c3a610b92343090ee7acf65e68c21d131a91": {
  "panel": "Panel 0",
  "models": ["Anbernic RG351V", "R33S", "R36S", "XU10"]
},
```

- Hash the value bytes exactly as stored, including the final zero byte. Do not hash the whole DTB file. The file-wide hash changes from system to system.
- `models` lists handhelds known to use that screen. A match narrows the handheld down; it does not prove which one it is.
- Entries without a `models` list are skipped by `readScreens` in `src/core/screens.ts`, with no message.

To compute a hash for a value you already have, run:

```bash
node -e "const c=require('crypto');process.stdout.write(c.createHash('sha256').update(Buffer.from('sample-panel-init-v1\0')).digest('hex'))"
```

`sample-panel-init-v1` is a made-up value used by the sample card. Do not add its hash to `data/screens.json`.

The easiest way to send in a new screen is with a [device report](https://github.com/go2max/rk3326-studio/issues/new?template=device-report.yml). When the app says "Not recognised", its card report shows the first part of the fingerprint.

**Test it without touching the real data.** `test/identify.test.ts` builds a small table in place of `data/screens.json`, using `readScreens`. Do the same: write a table with your key, then check that the match comes back. Use `makeDtb` (below) to build a DTB with a known value.

## Example 3: add a tool

A tool is one entry on the **Tools** tab. The step-by-step guide is [adding a tool](adding-a-tool.md). A real read-only example is the storage space tool:

| File | What it does |
|---|---|
| `src/core/storage-space.ts` | Works out what uses the space. Plain TypeScript. |
| `src/main/tools/storage-space.ts` | Connects it to the window. It asks no write permission, because it changes nothing. |
| `src/renderer/src/tools/storage-space/tool.tsx` | The screen. |
| `test/storage-space.test.ts` | Its tests. |

The main file starts with a note saying the tool is read only. Copy that habit: say at the top whether the tool changes anything.

## Making a pretend card for a test

Tests never use a real card. Use these helpers from [`src/core/sample.ts`](../src/core/sample.ts):

- **`makeSampleCard(folder)`** writes a small pretend card into `folder` and returns a `Drive` for it. It has a `BOOT` folder with a `boot.ini` and a DTB, and an `EASYROMS` folder with empty game files. `test/backup.test.ts` uses it like this:

  ```ts
  const card = await makeSampleCard(join(root, 'card'))
  ```

  Create `root` with `mkdtemp` in your test, and delete it in `afterEach`.

- **`makeDtb(model, compatible, { panelInit })`** builds a valid DTB in memory. Pass `SAMPLE_PANEL_INIT` for `panelInit` to get a known screen value.
- **`encodeDtb(tree)`** builds a DTB from your own tree, for damaged or unusual files.
- **`makePng(width, height, pixel)`** builds a small picture.

For games in a test folder, `test/games-card.test.ts` has a `put(base, relativePath, content)` helper that writes a file and sets its date. Copy it into your test.

Give each test its own `mkdtemp` folder so tests never share files. Use names Windows allows in test folders and files: no `:`, `?`, `*`, `"` or `|`.

## Checking your change

1. `npx vitest run test/<your-file>.test.ts`: your own tests.
2. `npm run check`: everything, as GitHub runs it.
3. Look at the result in the app: `npm run dev`. Check the change with something in the list, not an empty screen.
