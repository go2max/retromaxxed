; crash.gb: shows a tile for 2 seconds, then runs an illegal opcode ($D3) that the CPU cannot leave.
INCLUDE "common.inc"
GBHeader

SECTION "Code", ROM0[$0150]
Entry:
    di
    ld a, $E4
    ldh [$FF47], a
    ld hl, $8010
    ld b, 16
    ld a, $FF
.f1: ld [hli], a
    dec b
    jr nz, .f1
    ld a, 1
    ld [$9800], a
    ld a, $91
    ldh [$FF40], a
    ld bc, 120
Count:
    ldh a, [$FF44]
    cp 144
    jr nz, Count
.vb: ldh a, [$FF44]
    cp 144
    jr z, .vb
    ld a, c               ; animate until the freeze: tile flips every 16 frames
    and $10
    ld a, 1
    jr z, .put
    ld a, 2
.put: ld [$9800], a
    dec bc
    ld a, b
    or c
    jr nz, Count
    db $D3                ; illegal opcode
    jr Entry
