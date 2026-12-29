@ crash: the square flips for 2 s, then an undefined instruction runs (the CPU cannot go on).
.include "common.s"
start:
    mov r0, #4
    mov r0, r0, lsl #24
    mov r1, #0x400
    orr r1, r1, #3
    strh r1, [r0]
    mov r6, #6
    mov r6, r6, lsl #24
    mov r8, #0
mainloop:
wait0:
    ldrh r2, [r0, #6]            @ leave the vblank first, so each frame counts once
    cmp r2, #160
    bhs wait0
wait1:
    ldrh r2, [r0, #6]
    cmp r2, #160
    blo wait1
    add r8, r8, #1
    cmp r8, #120
    bhs bad
    tst r8, #0x10
    moveq r10, #0x1F
    movne r10, #0x7C00
    strh r10, [r6]
    b mainloop
bad:
    .word 0xE7F000F0            @ undefined instruction
    b bad
