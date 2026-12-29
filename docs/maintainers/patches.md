# The List of Patches: how an entry is written

One entry per fix, in `data/patches.json`. The reader is `src/core/patches-list.ts`. An entry it can't fully read is refused, and the reason is shown to a maintainer. The app never runs anything from the list.

Fields: `id` (plain id), `title`, `seen` (the exact words on the screen), `words` (what a person might type), `cause`, `proof` (how we know), `system`, `emulator`, `file` (name, bytes, SHA-256; or null), `change` (one of: `setting`, `card-repair`, `cue-names`, `open-tool`, `steps`), `check`, `undo`, `state` (`idea`, `repaired-on-copy`, `tried-on-handheld`, `confirmed`), `sources` (https links only).

An `idea` entry is shown to read only. Only a state after `idea` may be offered as a fix, and only with preview and Undo.
