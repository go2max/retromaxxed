#!/bin/sh
# Builds the Game Test Run harness from the pinned official mGBA source (MPL-2.0).
# Usage: build.sh <empty-or-new-work-folder>   Output: <work-folder>/harness
# Needs: git, cmake, make, a C compiler, zlib. No network except the git clone of the pinned tag.
set -eu
MGBA_TAG=0.11.0
MGBA_COMMIT=d93e4449b8b2ed334e70bd1eb629d3a4484851cb
HERE=$(cd "$(dirname "$0")" && pwd)
W=${1:?usage: build.sh <work-folder>}
mkdir -p "$W"
W=$(cd "$W" && pwd)
if [ ! -d "$W/mgba-src" ]; then
  git clone --quiet --depth 1 --branch "$MGBA_TAG" https://github.com/mgba-emu/mgba "$W/mgba-src"
fi
got=$(git -C "$W/mgba-src" rev-parse HEAD)
if [ "$got" != "$MGBA_COMMIT" ]; then echo "wrong mGBA commit: $got" >&2; exit 1; fi
mkdir -p "$W/mgba-build"
cd "$W/mgba-build"
cmake -G "Unix Makefiles" "$W/mgba-src" -DLIBMGBA_ONLY=ON -DBUILD_SHARED=OFF -DBUILD_STATIC=ON -DCMAKE_BUILD_TYPE=Release \
  -DUSE_ELF=OFF -DUSE_LZMA=OFF -DUSE_SQLITE3=OFF -DUSE_FFMPEG=OFF -DUSE_LIBZIP=OFF -DUSE_MINIZIP=OFF \
  -DENABLE_SCRIPTING=OFF -DENABLE_DEBUGGERS=OFF > cmake.log 2>&1
make -j"$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)" mgba > make.log 2>&1
# The compile defines must match the library build, or the structs differ and the program crashes.
DEFS=$(sed -n 's/^C_DEFINES = //p' CMakeFiles/mgba.dir/flags.make)
# Windows (MSYS2 MinGW shell) needs the .exe name; Linux and macOS do not use a suffix.
# Platform libraries libmgba's objects need: CoreFoundation on macOS (config.c), the Windows shell and ole libraries on Windows.
EXT=""
PLATFORM_LIBS=""
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) EXT=.exe; PLATFORM_LIBS="-lshlwapi -lshell32 -lole32 -luuid -lws2_32" ;;
  Darwin*) PLATFORM_LIBS="-framework CoreFoundation" ;;
esac
"${CC:-cc}" -O2 -Wall -Wno-unused-variable $DEFS -I"$W/mgba-src/include" -I"$W/mgba-build/include" -I"$W/mgba-build" \
  -o "$W/harness$EXT" "$HERE/harness.c" "$W/mgba-build/libmgba.a" -lz -lm -lpthread $PLATFORM_LIBS
cp "$W/mgba-src/LICENSE" "$W/LICENSE-mGBA.txt"
echo "built $W/harness$EXT from mGBA $MGBA_TAG ($MGBA_COMMIT)"
