# 6: Name the system from the card (OS flavor detection)

## What it does
Looks at the card for a few markers and gives a named system, with a plain-words reason:
- Certain, most likely, can't tell between two or more, couldn't tell, or unknown.
- Shown on the card screen as "Named as", and in the card report text as "Named as" with the reasons.
- The version is never read. It sits on the Linux part, which Windows and Mac can't read. The report says "Version: not read".

## Files
- `data/system-markers.json`: the markers. Each has a source link to the file it came from.
- `src/core/system-name.ts`: reads the table and decides. Also the short line for the screen.
- `src/core/scan.ts`: `scanBoot` also returns the root file names; `scanCard` fills `systemName`.
- `src/core/types.ts`: `CardReport.systemName` (optional, so older reports still work).
- `src/core/report-text.ts`, `src/renderer/src/Report.tsx`: show the result.
- `test/system-name.test.ts`: 14 tests, including a read-only check of a card folder.

## Decisions
- Family detection in `src/core/identify.ts` is unchanged. Other code (suggestSystems, first start, bring-over, check-up) still uses it.
- The named system is a separate result, so a card with an AmberELEC or ROCKNIX label still reads "unknown" as a family, as before.
- "Certain" needs two or more markers for one system. Right now every system has one marker, so the best answer is "most likely". A label or file name can be copied to another card.
- Markers only count on partitions the computer can read: labels (any partition) and file names (start-up partition, when mounted).
- A start-up partition that exists but can't be read gives "couldn't tell" when nothing else matches, never "unknown".
- Systems with no source we could open are left out: ArkOS (its repo page opened, but no file was read), dArkOS, dArkOSen (the link returned 404).

## Not done or not tested
- No real cards were available, so the markers were taken from build scripts. Each one still needs a check on a real card.
- ArkOS, dArkOS and dArkOSen have no markers yet.
- The version is not read.
- The "Done when" item about real cards is not met.

## If this breaks, look at
- `data/system-markers.json`: a bad or missing source link makes that marker skip silently (see `readKnownSystems`).
- `identifyKnownSystem` in `src/core/system-name.ts`: the rules for each answer.
- `scanCard` in `src/core/scan.ts`: `startUpFiles` must be null when the start-up partition can't be read.
