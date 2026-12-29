#!/bin/sh
# Used only by the Test-run harness workflow on Windows: the MSYS2 MinGW tools first, then build.sh.
# Run from the repository folder by the MSYS2 bash that comes with the runner image.
set -eu
export PATH=/mingw64/bin:$PATH
CC=gcc sh tools/test-run-harness/build.sh harness-build
