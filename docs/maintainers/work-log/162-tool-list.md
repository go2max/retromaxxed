# 162: Checked community tools list (part 1: the list and its check)

## What it does
Adds the short list of community tools that this project checks itself. Each entry has the name, what it does, author,
licence, source, a fixed version, a download pinned to one commit, size, SHA-256, systems, the files it puts on the card,
what it changes, how to remove it, and who checked it and when. A check refuses any entry that is incomplete or
that doesn't match the rules, and it names every problem it finds.

## Files
- `data/community-tools.json`: the list. Empty for now.
- `src/core/community-tools.ts`: the format, the strict check, and the rules for download addresses and file names.
- `test/community-tools.test.ts`: 47 tests. The shipped list must pass. Damaged entries must be refused with a reason.

## Decisions
- A download must be a raw.githubusercontent.com address with a 40-character commit id in its path. A branch name is
  refused, because a branch can change after review.
- File names are plain: no slash, no reserved Windows names (CON, COM0-9, LPT0-9), no leading dot, no trailing dot or
  space, no `: * ? " < > |`.
- `realHandheld` must read `not-tried`. Nothing is marked as tested on a real handheld.

## Candidates looked at (curl on raw.githubusercontent.com only)
- **Fire4ArkOS** (#169): out. Its installer runs as root, rewrites `/etc/apt/sources.list`, and installs packages with
  unpinned `apt-get`. Its zip is only on the GitHub releases page, not on raw, so no checksum could be computed from a
  download. Licence is GPL-3.0.
- **christianhaitian/arkos**: out. MIT licence, but it is the ArkOS operating system, not a tool for the Tools menu.
- **PortMaster-GUI**: out. PortMaster is #35/#150, not this list.
- No other candidate was checked. The search tools were not allowed, and `gh` is limited to this repository.

## Not built in this part
- The download, install, update and removal steps, the page and the help entry. With no entry to install, that code
  could not be run against a real tool, so it was left out. Next step: once an entry passes the check, build them on
  `readChecked` (src/core/app-update.ts) and `applyToolFiles` (src/core/changes.ts), with a new change kind.
- No screenshots: no page exists yet. The page stays hidden while the list is empty.
- Not run on a real handheld, and not run on any card.

## If this breaks, look at
- A new entry is refused: the message names the field. Compare with the fixed rules in `community-tools.ts`.
- The shipped list fails: `data/community-tools.json` must keep `"format": 1`.
