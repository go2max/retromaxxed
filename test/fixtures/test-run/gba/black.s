@ black: forced blank (screen off), then nothing happens.
.include "common.s"
start:
    mov r0, #4
    mov r0, r0, lsl #24
    mov r1, #0x80               @ forced blank
    strh r1, [r0]
forever:
    b forever
