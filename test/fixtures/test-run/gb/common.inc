; Shared header for the test ROMs. Written for Game Test Run tests. CC0: no rights reserved.
MACRO GBHeader
    SECTION "Header", ROM0[$0100]
    nop
    jp Entry
    ds $150 - @, 0
ENDM
