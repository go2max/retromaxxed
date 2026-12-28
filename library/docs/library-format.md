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

## status.json

Public, one line per save. Anybody can read it before sending a file, so the app can say "already sent" without sending anything about the person's files. It is built by the robot from `index.json`, `removed.json` and the queue's records (`state/queue.json`). It is never edited by hand and can always be rebuilt: delete it, run `node robot/check-share.mjs status` from the library's root, and the bytes are the same.

```json
{
  "format": 1,
  "entries": [
    { "save": "64 lower-case hex characters", "kind": "save", "status": "waiting", "issue": 4 },
    { "save": "64 lower-case hex characters", "kind": "save", "status": "accepted", "day": "2026-12-28", "item": "4f2a9c01d3b87e65" },
    { "save": "64 lower-case hex characters", "kind": "save", "status": "denied", "reason": "flagged", "resend": false, "day": "2026-12-28" }
  ]
}
```

- `save`: the save's identity, as in `index.json`. The same save is one line, whatever its note or file name.
- `kind`: `save` now. `fix` and `game` are reserved for later.
- `status`: one of `waiting`, `checking`, `needs-person`, `accepted`, `denied`, `removed`.
- `issue`: the number of the issue that holds the place. Only for open statuses. A queue position is never stored: it is the rank among `waiting` and `checking` lines, by `issue`, from 1.
- `reason`: a fixed code from the robot's list (for example `flagged`, `limit-total`, `removed`). No text from people.
- `resend`: whether the same save may be sent again, by anybody. False only when the reason lies in the save's own bytes (wrong size, a program, an archive, flagged by the malware check, removed). A link in a note, a wrong console or a daily limit never blocks the save for others.
- `day`: the day of the last change, `YYYY-MM-DD`.
- `item`: the item's id in `index.json`, only when `accepted`.

Rules, all in `robot/src/status.ts`:

- A save has at most one holder. Removed beats accepted, accepted beats any open place, and the first open issue keeps its place. A second issue for the same save is answered with the holder's status and closed, at every stage.
- Allowed moves: waiting to checking, waiting to needs-person, waiting to denied; checking to waiting, needs-person, accepted or denied; needs-person to checking, accepted or denied; accepted to removed only. Nothing else. An accepted save never goes back to waiting, and a denied record never moves: a new try is a new issue.
- Size: one line is about 150 to 170 bytes, so 100,000 saves are about 16 MB. Over 5 MB, `status.json` becomes `{ "format": 1, "split": "first-hex", "files": { "0": "status/0.json", ... } }`, and each `status/<c>.json` holds the saves whose identity starts with `<c>`. At 100,000 saves that is 16 files of about 1 MB each.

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
