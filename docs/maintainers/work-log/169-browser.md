# 169: Handheld web browser (Fire4ArkOS): why it is not offered

## What was looked at
Public pages only, read on 31 December 2026. The repository was read with a shallow git clone (git reads work for this
session); the releases page and its API answered 403 (session policy), so the release list could not be read.

- Project: https://github.com/Cheemsdoge28/fire4arkos, commit 3775189624cc2ca4b64f84603ac0a050abf547f5, GPL-3.0 (LICENSE).
- README (v1.5.43): install means copying a `Fire4ArkOS` folder from a zip "from the Releases page" into `EASYROMS/tools/`,
  then running `Install-Fire4ArkOS.sh` on the handheld and rebooting. Audio is silent on some hardware (README, "Audio Status").
- Committed zip `Fire4ArkOS-20260504.zip`: 109808 bytes, SHA-256 68d4a5d27de7c2fc097c9cf9bbb4fdcce4faf6d8dc210b02c16484e5d7bc3a49.
  Its own `RELEASE_NOTES.txt` says "runtime package (2026-05-03)". It holds `bin/browser.arm64` (120072 bytes) and `install.sh`.
- `Install-Fire4ArkOS.sh` (359 lines) and the zip's `install.sh` (16954 bytes) are different files.

## Why it is not offered
1. **No release we can pin.** The zip's date and the README version (1.5.43) disagree, and the release list could not be read.
   A download pinned to the committed zip would be a file we cannot say is the published one.
2. **The installer changes the system's package sources.** `Install-Fire4ArkOS.sh` runs as root (lines 1-20 self-elevate) and
   rewrites `/etc/apt/sources.list` to old-releases.ubuntu.com (lines 214-219). It runs `apt-get install` for a long list
   (lines 233-234), holds packages with `apt-mark hold` (line 238), and writes `/usr/local/bin` links (lines 321-322).
3. **The browser is a prebuilt binary** (`bin/browser.arm64` in the zip). The installer uses it when present and compiles
   with `make native` otherwise, or with `--rebuild`. We did not check that the binary matches that source.
4. **Not tried on a handheld** by this project.

## What would change that
- A GitHub release (or a tag) whose file we can download and check, with its size and SHA-256 written in the list entry.
- Source for the binary, and a build from that source that matches it, or a reviewed reason to trust it.
- An installer that does not touch apt sources or hold packages, and that only copies files and asks before anything else.
- A test on a real ArkOS and dArkOS handheld, written up in the entry.

Until then the list stays empty (`data/community-tools.json`). The browser remains a possible entry under #162.

## Neutral note
These are facts about one project's packaging, not a judgement of its author's work. Fixes belong with the author.

## If this changes
Add one entry in `data/community-tools.json` through a pull request that follows `docs/maintainers/community-tools.md`.

Refs #169
