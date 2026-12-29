# 359 · Fill this card from a folder: five faults

**What it does.** Five fixes to the "Fill this card from a folder" tool, found on a real Mac with 8,909 files.

**Files.** `src/renderer/src/tools/card-hold.ts` (new), `tools/index.tsx`, `App.tsx`, `src/main/index.ts`, `src/main/tools.ts`,
`src/core/bring-over.ts`, `src/core/fill-estimate.ts`, `src/core/fill-card.ts`, `src/main/tools/fill-from-folder.ts`,
`tools/fill-from-folder/tool.tsx`, `src/preload/index.ts`, plus the size helpers in six tools and `games/FilterPanel.tsx`.

**Decisions and causes.**
1. *Result lost.* The card list is polled. A card that dropped out of one poll closed the page; when it came back it was
   opened again (overview). A held card now stays while a tool is open, and a card that comes back is not opened over it.
   The hold is at the tools tab, so every tool gets it.
2. *No quit during a copy.* The close dialog only said "wait". Now it asks: keep going, or stop and quit. Stop cancels
   the copy at the end of the file in hand, then quits. A system quit also stops the copy.
3. *Room.* Correct: each file takes whole blocks (128 kB here, the card's block size when it reports 32 kB or more).
   Many small files make the room much bigger than the bytes. The page now says so.
4. *Sizes.* Decimal (1 GB = 10^9 bytes), labelled kB/MB/GB, as macOS and card labels show. One formatter (`format.ts`).
5. *Time.* Before: a range from files and bytes (new card to old stock card), calibrated on the measured run.
   During: time left from the real speed so far, counting files as well as bytes. Also found: the copy counted each
   streamed file twice, so progress overshot (126 MB of 65 MB). Fixed in the copy engine, with a test.

**Tested.** tsc; vitest: card-hold, quit-during-work, size-labels, fill-time (incl. the byte count, fails without the fix),
fill-card, fill-from-folder-tool, fill-result, format, new-cards, disc-playlists, patches, portmaster-install.
Real app under xvfb (sample card, folder stubbed in the main process): preview, fill, done line kept; "Stop and quit"
exits in about 0.5 s mid-copy; "Keep going" keeps the window, copy finishes, later close quits.

**Not done.** Not tested on a real Mac or card. The card-removal path (card drops out of the poll) is covered by source
tests only. "What stays after stop" is not checked on a real card (the sample card is removed on quit by design).
Other 1024 counts in core messages were not changed. The "1 folders" wording is old text, left as it is.

**If this breaks, look at.** `card-hold.ts` and the poll in `App.tsx` (a page closing or re-opening); the close handler
and `stopAndQuit` in `src/main/index.ts`; `timeLeftSeconds` and `fillTimeRange` in `fill-estimate.ts`; the byte
accounting in `pump` in `bring-over.ts`.

**Pull request text (not opened here, per the brief).** What: the five fixes above. Tested: as listed. Not tested: as listed.
Done-when: none set in the issue body; the issue body describes card-file repair, not this tool, so no table.
