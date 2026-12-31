#!/bin/sh
# Makes the made-up files that scripts/walk/add-games.mjs drops. Nothing here is a real game.
# Usage: sh scripts/walk/make-add-fixtures.sh <empty or new folder>
# Needs zip (and python3 with py7zr for the .7z case; without it that case is skipped and says so).
set -e
F="$1"
[ -n "$F" ] || { echo "give a folder"; exit 2; }
mkdir -p "$F/folder/gba/extra" "$F/folder/Super Nintendo" "$F/z1" "$F/z2" "$F/z3" "$F/zips" "$F/cue" "$F/cuenobin" "$F/same"
for n in folder/gba/Mario.gba folder/gba/Metroid.gba folder/gba/extra/Pokemon.gba "folder/Super Nintendo/Zelda.sfc" folder/.hidden.gba folder/notes.txt; do
  printf 'GAMEDATA %s\n' "$n" > "$F/$n"
done
printf 'AAA-GBA' > "$F/z1/Alpha.gba"; printf 'BBB-GBA' > "$F/z1/Bravo.gba"
(cd "$F/z1" && zip -q ../zips/one-kind.zip Alpha.gba Bravo.gba)
printf 'CCC-GBA' > "$F/z2/Charlie.gba"; printf 'DDD-SFC' > "$F/z2/Delta.sfc"
(cd "$F/z2" && zip -q ../zips/two-kinds.zip Charlie.gba Delta.sfc)
printf 'EEE-GBA' > "$F/z3/Echo.gba"
if python3 -c 'import py7zr' 2>/dev/null; then
  python3 -c "import py7zr,sys; a=py7zr.SevenZipFile(sys.argv[1],'w'); a.write(sys.argv[2],'Echo.gba'); a.close()" "$F/zips/game.7z" "$F/z3/Echo.gba"
else
  echo "py7zr not installed: no game.7z made (the 7z case is skipped)"
fi
printf 'CUETEST' > "$F/cue/Disc.bin"
printf 'FILE "Disc.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n' > "$F/cue/Disc.cue"
printf 'FILE "Lonely.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n' > "$F/cuenobin/Lonely.cue"
# Case (c): a file already on the card (same name, other content) is made when the walk runs, from this:
printf 'SAME-NAME-OTHER-CONTENT' > "$F/same/Mario.gba"
# Case (f) and (e): a large made-up file (1.5 GB of zeros). Deleted by the walk afterwards.
[ -f "$F/big/Big-Stop-Test.gba" ] || { mkdir -p "$F/big"; dd if=/dev/zero of="$F/big/Big-Stop-Test.gba" bs=1M count=1536 2>/dev/null; }
echo "fixtures in $F"
