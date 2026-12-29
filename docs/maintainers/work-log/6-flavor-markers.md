# 6: Flavor markers and the handheld's note (ArkOS, dArkOS)

## What it does
- Reads the system name the handheld app wrote at its last start (`rk3326-studio/helper.json`, "system").
- The handheld takes "system" from the title line of `usr/share/plymouth/themes/text.plymouth` (the name). "base" is PRETTY_NAME (what it is based on, e.g. Debian or Ubuntu). A link, a damaged title or a missing file falls back to PRETTY_NAME.
- A name that is only a general Linux name (Debian, Ubuntu, Armbian, GNU/Linux) is never shown as the system: "It is based on ...".
- A note and a marker agree when the name part matches (no version, date, brackets or case): "dArkOSRE 2.0" agrees with "dArkOSRE". "dArkOS" and "dArkOSRE" differ: "can't tell".
- Mac files (names starting with ".") in the start-up folder are skipped when comparing dates.
- Uses it only when the start-up (BOOT) partition was not written after that start. Then the card says "as the handheld said at its last start".
- Dates too close to tell apart, or files that can't be dated: "most likely", with the reason.
- Stale, damaged or invalid notes are said so and not used.

## Files
- `src/core/helper-system.ts` (new): reads and checks the note; decides current, stale, undecided, bad or none.
- `src/core/system-name.ts`: the note joins the marker answer. New status `handheld-said`. A note and a marker naming different systems give "can't tell between".
- `src/core/scan.ts`: calls the reader and passes the result to `identifyKnownSystem`.
- `src/core/check-up.ts`, `src/renderer/src/Report.tsx`: show the new status.
- `test/helper-system.test.ts` (new): real temp folders, a hash check that nothing on the card changes.
- `test/helper-status-boot.test.ts` (new): runs boot.sh's `plymouth_title` and `write_status` on a fake root (both, one, link, damaged, none).
- `handheld/payload/boot.sh`: writes "system" and "base". HELPER_VERSION unchanged (0.2.0).

## Decisions
- Stale rule: a start-up file dated more than 2 s after the note means the card was rewritten after the last start. Within 2 s is "undecided" (FAT dates are 2 s apart).
- A copy tool that keeps old file dates can hide a rewrite. The reader can't see that, so it says "most likely" only when the dates are close or missing. This is a known limit; a real card must confirm it.
- The note is shown as text in quotes. Only letters, digits, spaces and . _ ( ) - are kept, up to 80 characters. It is never a path.
- An old note with no "system" key is "none" (markers decide). A note that is not JSON is "bad", never "none".
- Names: the Linux title file is on the Linux part, which the handheld can read but a computer can't. Only the note is used here.
- No ArkOS or dArkOS file markers were added. The ArkOS repo tree could not be listed, and the dArkOSen README names no boot file. Without a citable source, the answer stays "ArkOS or one of its successors" (existing family wording).
- The version is not read from the Linux part. The only version shown is what the handheld wrote inside its name.

## Not done or not tested
- No real card or handheld was available. The "Done when" lines for real cards are on #305, not checked here.
- Real app: opened the sample card under xvfb, wrote a helper.json into the copy as it appeared, and the Overview row read "dArkOSRE 2.0 (2025-08), as the handheld said at its last start" (1080 light). The 640 dark shot was taken but not looked at in detail.
- The handheld side (boot.sh write_status) is tested with a fake root only, not on a handheld.
- Only the games partition is searched for the note. A note on the other games card is not read.
- The handheld's note is written by the app's start-up script, which was not run here.

## If this breaks, look at
- `readHelperSystem` in `src/core/helper-system.ts`: the stale rule (2 s tolerance) and the file path `rk3326-studio/helper.json`.
- `identifyKnownSystem` in `src/core/system-name.ts`: the order of the note and the markers.
- `scanCard` in `src/core/scan.ts`: the note is read after the screen check; it needs the games and BOOT folders.
