# PlayStation cue and SBI files, for repairs

`psx-cue-sbi-collection.zip` holds 9,572 `.cue` sheets and 91 `.sbi` files for PlayStation games, plus the
collection's own `README.md` and `disk.hash` (SHA-1 of each disc image, by file name).

- **What it is for:** repairing someone's PS1 games by hand. A game kept as a bare `.bin` with no `.cue` won't start;
  the right cue sheet, named like the `.bin`, fixes that. A European game with LibCrypt protection needs its `.sbi`
  next to the disc, or it stops or misbehaves partway in.
- **What it is not:** there are no games or disc data in it. It is text, and the small `.sbi` files.
- **Not in the app:** nothing in `src/` reads it, and it is not in the download (`electron-builder.yml` packs `out/**`
  only). It is kept here as reference for people doing repairs.

## Where it came from

From [opsxcq/psx-cue-sbi-collection](https://github.com/opsxcq/psx-cue-sbi-collection) (the `master` branch, as a zip),
added on 29 December 2026 at the owner's request. Most files come from redump.org, the rest from emuparadise.me, as that
collection's README says. Its `generate-cue.sh` was left out.

**That repository has no license.** The files are mostly facts about discs (track layout, file names, the protected
sectors), but there is no grant to copy them. Before anything here is shipped with the app or relied on, the
cue sheets should be made from a source with clear terms, such as the redump `.dat` in libretro-database, which the app
already downloads for checking games.

## Checking a cue against a disc

A single-track cue (`TRACK 01 MODE2/2352`) fits a `.bin` only when the `.bin` is the full size the redump list gives.
A cue cannot repair a disc image that is cut off: the 29 December card check found four PS1 images that were about a
tenth of their size, and those need a whole copy.
