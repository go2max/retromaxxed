# 77: Help bundle (Make a help bundle tool)

## What it does
A tool in the Check and repair group. It reads the card and builds a short list of files:
a summary to paste (the card report and notes about what could not be read), boot.ini,
the names and SHA-256 hashes of the start-up files boot.ini loads, and the cleaned logs.
The person reads and unticks files, then saves one zip to a folder they choose.

## Files
- `src/core/help-bundle.ts`: gathers the files, cleans text line by line, packs the zip (yazl).
- `src/main/tools/help-bundle.ts`: `preview` and `save` actions. Keeps the last preview's text in memory.
- `src/renderer/src/tools/help-bundle/tool.tsx` and `tool.css`: the review screen.
- `src/core/logs.ts`: `redact` is exported; it also removes cheevos and serial values. An
  unreadable log adds a note. Bad UTF-8 is still shown, as the log viewer's test expects.
- `test/help-bundle.test.ts`: 26 tests.

## Decisions and why
- Allow list only. The zip holds the files listed above and nothing else. Games, BIOS, saves,
  wifikeyfile.txt and network folders are never read into it.
- The window sends a token and ids. The text is kept in the main process from the preview, so the
  zip holds exactly what was read. Ids and token are checked by `parseSaveRequest`.
- A line with a private word (Wi-Fi, password, token, cheevos, serial, e-mail, IP, MAC, user name)
  is left out whole and marked. If that line ends in "=" or a key name, the next line goes too, in
  case the value is on it. Other lines have values and addresses removed.
- A log with bytes that are not text is left out and noted. Logs are cut at 200 KB each by logs.ts,
  and the logs together are capped at 2 MB.
- The computer name is not used (OS type and release only). Preview holds no busy flag: it only
  reads. Saving a zip changes nothing on the card, so nothing goes to History.

## Not done or not tested
- Not tested: the `save` action and its save dialog (core parts are tested). The window was
  checked by screenshot only (1080px light, 640px dark).
- No 10,000-game test: the bundle has counts, not game names.
- Redaction is by pattern. A secret split over lines with no key word is not caught.

## If this breaks, look at
- Missing lines in the zip: `cleanLines` and `RISKY` in `src/core/help-bundle.ts`.
- Secrets still showing: `redact` in `src/core/logs.ts`.
- A stale list or refused save: `parseSaveRequest` and the token in `src/main/tools/help-bundle.ts`.
