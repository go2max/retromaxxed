# Copy anyway for a flagged game (#362, part)

## What it does
A game file that scanners warned about is still not copied by default. Its row says how many scanners warned and has a **Copy anyway** button, with one calm sentence: a warning can be a false alarm, copy it only when you know where the file is from. Pressing it applies to that one file, in that one plan. Pressing **Take back** undoes it. Nothing is remembered for the next time.

Programs and scripts never get the button. An archive (.zip, .7z) gets it only when its destination is a console's game folder. The ports folder never gets it, and PortMaster is not touched.

## Files
- `src/core/game-import.ts`: the rule. `planImport` takes `anyway` (item ids), marks each row `copyAnyway` and `chosen`, and returns `invalidAnyway` for any id not offered the choice. A file held back only by a warning still holds its set together.
- `src/main/safe-files-gate.ts`: the gate also returns the scanner counts (`warned`). PortMaster uses it unchanged.
- `src/main/tools/game-importer.ts`: the session keeps the checksum of each warned file from the check. A chosen file is read again and must still have that checksum. A changed or un-offered id is refused. The choice is part of the text the copy must match. History gets "Copied although N of M scanners warned".
- `src/renderer/src/tools/game-importer/tool.tsx`: the button, the sentence, "Pick your game files.", and the summary.
- `data/help/jobs-a.json`, `docs/guide/store-games-zip.md`: wording, and two guide sentences.

## Decisions
- The choice is per file and per plan. A new choose clears it. Nothing is stored.
- The checksum is read again only for files chosen to copy anyway, so a normal preview stays quick.
- A file refused for another reason (name, existing name, not whole) still refuses after the choice. Its reason is shown instead.
- Settings pages (`SafeFilesSettings.tsx`, `SafeCheck.tsx`) say nothing now untrue, so they are unchanged.

## Tested
- `test/safe-check-copy.test.ts`: default blocked, chosen copied, take back, program refused when asked, archive with and without a destination, un-offered id, other refusals not overridden, set held together until the warned member is chosen.
- `test/game-importer-copy-anyway.test.ts`: the same through the tool, with the Safe Files answer faked; a changed file refused; a made-up id and a badly shaped list refused; History text.
- Breaking the offer check once made the program test fail (checked, then restored).
- House tests, importer, Safe Files, PortMaster suites, `tsc --noEmit`, `npm run build`, `scripts/check-start.mjs` under xvfb: all pass.
- Pictures (fake answer seeded in a local test queue file, no network): `work/362b/row-light-1080.png` and `work/362b/row-dark-640.png` in the scratchpad.

## Not done or not tested
- The Safe Files check itself, the key, the queue and the VirusTotal terms: not changed here.
- Real handheld and real files: not tried. No real sample was used.
- Issue #362's own "Done when" lines are not met by this change. It covers only the copy-anyway part.
- A file that is both flagged and "already on the card" shows **Copy anyway**. Pressing it then gives the "already on the card" refusal. Not changed.

## If this breaks, look at
- `invalidAnyway` in `src/core/game-import.ts`, and the check in `replan` in `src/main/tools/game-importer.ts`.
- `copyAnyway` in `planImport`: a program or a missing destination should never get the button.
- The set rule: `safetyRefused` and `usable` in `planImport`.
