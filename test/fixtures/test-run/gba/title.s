@ title: a square's colour changes for 2 s, then stays still. Start or A changes it to green and keeps it there.
.include "common.s"
start:
    mov r0, #4
    mov r0, r0, lsl #24          @ r0 = IO base 0x04000000
    mov r1, #0x400
    orr r1, r1, #3               @ DISPCNT: mode 3, BG2
    strh r1, [r0]
    mov r6, #6
    mov r6, r6, lsl #24          @ r6 = VRAM 0x06000000
    add r9, r0, #0x130           @ r9 = KEYINPUT (0 = pressed)
    mov r7, #0                   @ phase: 0 intro, 1 still, 2 on
    mov r8, #0                   @ frame counter
    mov r10, #0x1F               @ red
mainloop:
wait0:
    ldrh r2, [r0, #6]            @ leave the vblank first, so each frame counts once
    cmp r2, #160
    bhs wait0
wait1:
    ldrh r2, [r0, #6]            @ VCOUNT
    cmp r2, #160
    blo wait1
    add r8, r8, #1
    ldrh r3, [r9]
    cmp r7, #0
    bne ph1
    tst r8, #0x20
    moveq r10, #0x1F
    movne r10, #0x7C00           @ blue
    cmp r8, #128
    movhs r7, #1
    b draw
ph1:
    cmp r7, #1
    bne draw
    and r4, r3, #9               @ bit 0 = A, bit 3 = Start
    cmp r4, #9
    beq draw                     @ nothing pressed
    mov r7, #2
    mov r10, #0x1F
    mov r10, r10, lsl #5         @ green
draw:
    strh r10, [r6]
    b mainloop
