@ GBA header for the Game Test Run test ROMs. CC0: written for these tests, no rights reserved.
.arm
.text
.org 0
    .word 0xEA00002E          @ b 0xC0 (start of code)
    .fill 156, 1, 0           @ logo area (not checked without a boot ROM)
    .ascii "RKTESTROM   "     @ title, 12 bytes at 0xA0
    .ascii "RKTT"             @ game code at 0xAC
    .ascii "01"               @ maker at 0xB0
    .byte 0x96                @ fixed value at 0xB2
    .byte 0, 0, 0, 0, 0, 0, 0, 0, 0   @ 0xB3..0xBB
    .byte 0                   @ version 0xBC
    .byte 0                   @ complement check 0xBD (set by build script)
    .short 0                  @ reserved 0xBE..0xBF
.org 0xC0
