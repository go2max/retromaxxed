# 23: Download a system image inside the app

## What it does
Looks up a project's newest GitHub release and lists its image files. The chosen file (or each numbered part) is
downloaded, each part is checked against its own GitHub digest, and the archive goes to the existing unpack-and-check
step. Nothing is written to a card here.

## Files
- `src/core/system-download.ts`: plan, press, resume, redirects, stall = lost, per-part digest, newer-release check.
- `src/core/release-lookup.ts`: releases address, one request, asset checks, grouping, checksum file, no-files flag.
- `src/core/handheld-match.ts`: which handheld a file name is for, from the sourced list only.
- `src/core/systems.ts`: `downloads` (with optional sha256) and `handhelds` (name, chip, source), read with checks.
- `data/systems.json`: `handhelds` for dArkOS: RG351MP = rk3326, source build_rg351mp.sh (`CHIPSET=rk3326`).
- `src/main/download-ipc.ts`, `src/renderer/src/move/DownloadPanel.tsx`, `src/preload/index.ts`.

## Decisions
- A digest from GitHub proves the copy is complete and the same as on GitHub. It is not a project-published hash.
  The window says "Checked" only when every part matched. A part with no digest is named as not checked.
- A wrong part is removed and named; the parts before it stay. Parts are hashed after they complete, not while they stream.
- Only one typed hash belongs to a single file; numbered parts use their own digests.
- Handheld: a listed RK3326 name is shown first; a listed other-chip name is counted, not offered; anything else is
  under "Others" with "We don't know which handheld this is for". No guessing from names.
- An empty asset list is "keeps its files somewhere else", not an error. No links are taken from release text.
- Text bodies are read as bytes, then decoded once.

## Not done or not tested
- No RK3566 name is sourced yet, so no file is marked "another chip". Needs a source (e.g. build_rg353m.sh).
- The sample card's board is only listed under dArkOSRE, which has no handheld names; no picture shows the RK3326 group.
- No file-to-board suggestion: the data links no release file to the person's board.
- Real GitHub untested. Pictures use a made-up release server.
- Main handlers have no unit tests; core, lookup and shape tests run (61 + new).
- Pre-existing failures on origin/batch-19 (handheld-tester, handheld-find) are not from this branch.

## If this breaks, look at
- `runDownload` (per-part digest, `digestNote`), `readHandheld`, `validAssets`, and `DownloadPanel` list grouping.
