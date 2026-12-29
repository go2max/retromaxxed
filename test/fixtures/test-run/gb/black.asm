; black.gb: screen off, nothing changes, ever.
INCLUDE "common.inc"
GBHeader

SECTION "Code", ROM0[$0150]
Entry:
    di
    xor a
    ldh [$FF40], a          ; LCD off
Forever:
    jr Forever
