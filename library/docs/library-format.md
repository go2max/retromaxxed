# Library format

The library is a public repository. The app reads two small JSON files and downloads files from it. Every file is checked against its SHA-256 before it is used. Version 1 is the only one so far.

## index.json

```json
{
  "format": 1,
  "items": [
    {
      "id": "4f2a9c01d3b87e65",
      "console": "gba",
      "game": "Test Game",
      "emulator": "mGBA",
      "progress": "Finished",
      "bytes": 2048,
      "sha256": "64 lower-case hex characters",
      "save": "64 lower-case hex characters",
      "date": "2026-12-28",
      "path": "files/<sha256>.zip"
    }
  ]
}
```

- `format`: the number 1. A newer number means the app should not guess; it should say so.
- `id`: the first 16 characters of `sha256`.
- `console`: a folder from `data/consoles.json` (lower case). Only consoles with a size list in `robot/src/size-rules.json` are listed.
- `game`: plain text, 1 to 200 letters. No control characters, no direction-changing characters, no links, no markup.
- `emulator`: plain text, up to 80 letters.
- `progress`: plain text, up to 200 letters. Usual values: Started, Halfway, Finished, Other.
- `bytes`: the size of the file in `files/`, a whole number.
- `sha256`: the SHA-256 of that file. The app checks it before use. The file is rebuilt by the robot, so this is the file's own hash.
- `save`: the save's identity: SHA-256 of the console folder, a line break, then the sorted SHA-256s of the save files, one per line. File names and notes are not part of it, so the same save is listed once.
- `date`: the day the robot listed the save, `YYYY-MM-DD`. No time. The date inside the file is not used.
- `path`: always `files/<sha256>.zip`. Never another folder, never `..`, never a backslash.
- `hidden` (optional, true or false): set by a maintainer. A hidden item is not shown.

Unknown fields are kept but never shown as known. A missing optional field is the same as false.

## removed.json

```json
{
  "format": 1,
  "removed": [
    { "id": "4f2a9c01d3b87e65", "save": "64 lower-case hex characters", "sha256": "64 lower-case hex characters" }
  ]
}
```

The app removes every item listed here from its list at the next refresh, and never downloads it again. The robot refuses any new share whose `save` is listed, so a removed save can't come back with a new note or name.

## files/

One zip per item, named by its SHA-256. A zip is a shared save: `share.json` plus the save's files under `save/`. See `src/core/share-format.ts` in the app for the rules. The robot checks every file again, so the app's checks are never the only ones.

## Limits

These are in `config.json` and can be changed there:

- `minAccountDays`: a GitHub account must be this old to share.
- `sharesPerPersonPerDay` and `sharesPerDay`: counted per UTC day in `state/limits.json`.
- `vtPerMinute` and `vtPerDay`: VirusTotal requests. Each request counts, polls included.
- `minEngines`: how many engines must answer before a file counts as checked.
- `publishing`: false stops all publishing. Waiting shares stay waiting. It is false in the shipped file.
- `maxPerRun`: how many open shares one run works through. `maxTries`: how many runs a waiting share gets before it stops (5). `retryHours`: the wait before the second try; each wait is that much longer. While `publishing` is false nothing is tried or counted.

Reports and hidden items: three different people reporting one item hides it until a maintainer looks. Not in this version.
