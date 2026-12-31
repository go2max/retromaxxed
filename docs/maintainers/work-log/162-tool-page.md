# 162: Community tools page, copy, update and removal (part 2)

## What it does
The **Community tools** page (Tools, group Handheld) shows each entry of the checked list. **Check the download**
fetches the pinned file and refuses it unless its size and SHA-256 match. It then shows the full text (every text file
of a zip). **Yes, copy it to the card** writes that one file into the games card's tools folder through changes.ts, so
History can undo it. A newer listed version can be offered. **Remove it** moves only the file the app added, and only
while it is unchanged.

## Files
- `src/core/community-install.ts`: the app's record per card (on this computer), card state, size and checksum check,
  system warning, text-only zip reader.
- `src/main/tools/community-tools.ts`: actions `list`, `check`, `install`, `remove`. Downloads through `readChecked`.
- `src/renderer/src/tools/community-tools/tool.tsx` and `tool.css`: the page.
- `src/core/changes.ts`: kind `community`, `applyCommunityToolFile`, `communityRecordRefusal`.
- `data/help/community-tools.json`, `docs/guide/community-tools.md`, `docs/maintainers/community-tools.md`.
- `test/community-install.test.ts`: 14 tests, made-up files in the system temp folder.

## Decisions
- **Fire4ArkOS (#169) is not listed.** `data/community-tools.json` stays empty. The only pinnable file is
  `Fire4ArkOS-20260504.zip` at commit 3775189624cc2ca4b64f84603ac0a050abf547f5: 109808 bytes, SHA-256
  68d4a5d27de7c2fc097c9cf9bbb4fdcce4faf6d8dc210b02c16484e5d7bc3a49. Its RELEASE_NOTES say "2026-05-03" while the
  README says v1.5.43, and the releases page is denied to this session, so we can't confirm it is the published release.
  Its installer runs as root and rewrites apt sources, and it holds a prebuilt binary we could not review. Not tried on a handheld.
- The app can't read ArkOS or dArkOS from a card, so every copy shows the system warning and needs a tick.
- A damaged record is refused as a whole. An unreadable card file says so; it is never "not installed".
- Update and removal trust only the record: the card file must still have the checksum the app wrote.

## Tested
- 14 new tests and the 47 from part 1 pass. Breaking the checksum check failed the "changed download" test; restored.
- House tests named in the brief pass (one row added to docs/maintainers/filling-in.md).

## Not done or not tested
- Pressed in the running app with a made-up entry: `scripts/walk/community-tools.mjs` (all presses pass). Faults it found
  and that were fixed: no tools folder on the sample card (copy failed); a copy after Undo was refused; the page showed
  stale state after a copy or an Undo.
- Not tried on a real handheld or real card. Undo is tested on temp folders only.

## If this breaks, look at
- "The list of tools can't be read": `checkCommunityList` in `src/core/community-tools.ts` names the field.
- "does not match" on a download: compare with `bytes` and `sha256` in the entry.
- "changed" on removal: the card file differs from the record; nothing is moved.
- Undo refused for a community change: `communityRecordRefusal` in `src/core/changes.ts`.
