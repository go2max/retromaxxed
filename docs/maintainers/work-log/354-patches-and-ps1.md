# 354: List of Patches, PS1 disc check, PS1 cards, duplicate titles

Refs #354. Owner findings: PS1 games open the memory card screen instead of starting. On a read-only copy of the owner's card, six disc images were cut off (the file is not complete); the .cue files were fine. One of the six is a PSP game. A game is listed twice under two names, and each copy has its own save.

## What it does
- **Disc check** (src/core/ps1-disc.ts): says whether a PS1 game will most likely start or end in the console's menu. Reads the .cue, the first sectors, the ISO 9660 header, SYSTEM.CNF and its program, the volume size against the file size (cut off), and the header of .chd, .pbp, .zip, .7z. Detects a PSP game by its PSP_GAME folder or UMD_DATA.BIN.
- **Card reader** (src/core/ps1-card.ts): reads, repairs (check bytes only) and makes PS1 memory cards. Layout from PSX-SPX, Memory Card Data Format.
- **PS1 tool** (src/core/ps1-cards.ts, tool ps1-cards): games, cards, and certain fixes: sheet capitals, a PSP file moved to psp (whole files only), an empty card for a game with none, card check bytes, and a capitals-only card rename through a temporary name (two records, one action; the second step undoes the first if it fails).
- **Same game twice** (src/core/same-title.ts, same-title-scan.ts): names that differ only by region, revision or version tags. Disc numbers are kept. Shown in Why won't it save?, with the newer save named. "Keep X in the menu, hide Y" is one gamelist.xml edit with Undo. Nothing merged, copied or deleted.
- **List of Patches** (data/patches.json, src/core/patches-list.ts, tool known-problems): strict reader; states include confirmed-on-copy; "I see an error" search.
- **Ports not complete** (src/core/ports-complete.ts, shown in Check PortMaster): a start script that is empty, zeros, random bytes or not text starting with #!; a script that names a ports/ folder that is not there; a folder that is empty or all zeros. Only bytes already on the card are read. A size that is a whole number of 8 KB and ends mid-line is a hint only. The advice is to install again and switch off with the menu. Re-install from a picked zip is NOT built: advice only.
- **Command-line helper** (scripts/check-ps1-discs.mjs, one bundled file, plain node): prints the same verdicts for a psx folder. Read only; links never followed; reads a few sectors at a time.

## Decisions
- Only checksum bytes of header and directory frames change; data frames have no checksum, so save bytes are never touched.
- applyRename refuses a move that changes only capitals, so that fix goes through a temporary name in two records. The rules were not loosened.
- Edit-only renames are accepted, and their records read back: two narrow changes in src/core/changes.ts.
- The existing `patches` tool is ROM patch files, not this list.
- Automatic / Technical uses MoreChoices from origin/issue-348-help-level: details are folded for "Do it for me", open for "Let me decide".

## Not done or not tested
- Re-install from an official zip picked by the person (#210 import): not built, advice only.
- Real card: not run here. The made-up set (six kinds of fault, good card, broken card, Mac file, three discs) was run through the app and the helper on a sample-card copy.
- Screenshots: PS1 screen, Known problems, same-title section and Check PortMaster at 640 and 1080, light and dark. The sample card's own zero-filled sample scripts show as not complete; that is the check working, not a real port.
- Not in this issue: repairing game files, Mac-downloaded PS1 zips. Not started.

## If this breaks, look at…
- Wrong menu verdict: src/core/ps1-disc.ts (readImage, assessImage).
- Card reads as damaged: src/core/ps1-card.ts (inspectCard).
- Same game twice wrong: src/core/same-title.ts (titleKey).
- A fix refused: src/main/tools/ps1-cards.ts (apply), src/core/changes.ts (runRename).
