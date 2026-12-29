; title.gb: shows a moving tile for about 2 seconds, then waits quietly.
; Start or A moves it on: tile 2 stays and a RAM byte changes. Nothing else.
INCLUDE "common.inc"
GBHeader

SECTION "Code", ROM0[$0150]
Entry:
    di
    ld a, $E4
    ldh [$FF47], a          ; BGP
    ld hl, $8010          ; tile 1: solid
    ld b, 16
    ld a, $FF
.f1: ld [hli], a
    dec b
    jr nz, .f1
    ld hl, $8020          ; tile 2: stripes
    ld b, 16
    ld a, $0F
.f2: ld [hli], a
    dec b
    jr nz, .f2
    ld hl, $9800          ; clear map
    ld bc, 1024
.clr: xor a
    ld [hli], a
    dec bc
    ld a, b
    or c
    jr nz, .clr
    xor a
    ld [$C000], a         ; phase 0 intro, 1 quiet, 2 on
    ld [$C001], a         ; frame counter
    ld [$C002], a         ; changes when the game goes on
    ld a, $91
    ldh [$FF40], a          ; LCD on, background on

Loop:
    ldh a, [$FF44]
    cp 144
    jr nz, Loop
    ld a, [$C001]
    inc a
    ld [$C001], a
    ld a, $10
    ldh [$FF00], a
    ldh a, [$FF00]
    ld b, a               ; bit 0 = A, bit 3 = Start (0 when pressed)
    ld a, [$C000]
    and a
    jr nz, .notIntro
    ld a, [$C001]
    and $20
    ld a, 1
    jr z, .set
    ld a, 2
.set: ld [$9800], a
    ld a, [$C001]
    cp 128
    jr c, Wait
    ld a, 1
    ld [$C000], a
    jr Wait
.notIntro:
    cp 1
    jr nz, Wait
    ld a, b
    and $09
    cp $09
    jr z, Wait            ; nothing pressed
    ld a, 2
    ld [$9800], a
    ld [$C000], a
    ld a, 1
    ld [$C002], a
Wait:
    ldh a, [$FF44]
    cp 144
    jr z, Wait
    jr Loop
