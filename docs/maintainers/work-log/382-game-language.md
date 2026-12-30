# 382: Language, region and version of a game

**Status: all four parts built and tested. Nothing tested on a real handheld or with real game files.**

## What it does
- **Window opens again.** A Buffer built at load and two Node imports reached the window through `src/core`. Region names, system name words and the Game Boy logo moved to pure modules or are built on use.
- **Details.** Each game's Details in the Games tab show Language, Region and Version. Each line says "from the name" or "from the game itself". Both are shown when they disagree. "not stated" when neither says. Read live for the opened game only, by the `game-facts` tool.
- **Note for all games.** "Note language and version for all games" in the Games tab: plan (progress, Stop, a summary), then "Save these notes", then Undo. The note is the app's own file on the card (`rk3326-studio/game-notes.json`).
- **PlayStation.** Disc id (for example SLUS_000.01) from SYSTEM.CNF, in `.iso`, `.img`, or the `.bin` a `.cue` names in the same folder. The region is the one the id prefix is usually sold for, and the note says "usually".
- **Search.** The Games tab search also matches the note text: "english", "rev 1".

## Files
`src/core/game-release.ts`, `game-release-read.ts`, `release-source.ts`, `game-notes.ts`, `ps1-disc.ts`, `region-names.ts`, `system-name-words.ts`, `search.ts` (note text), `ledger.ts` (one label). Tools: `src/main/tools/game-facts.ts`, `game-notes.ts`. Window: `src/renderer/src/games/GameFacts.tsx`, `NoteAll.tsx`, `useGameNotes.ts`, and a few lines in `Games.tsx`.

## Decisions
- The note file is keyed by game path, and used only while console and size match. A renamed game keeps its note when exactly one game of the same console and size is new. Other cases are not matched.
- The note stores language and version only. Region is shown in the details, not stored.
- A damaged note file is never overwritten; the plan says so. Save checks the card's file is the one planned.
- Undo puts back the previous file's bytes. The first save keeps an empty list as the earlier state (as game tags does), so Undo leaves an empty file, not no file.
- Zip and 7z games: the game itself is not read, and the line says so.

## Tests
`test/renderer-no-node.test.ts` (no Node import and no load-time Buffer in the window's reach), `game-release.test.ts`, `game-release-read.test.ts`, `game-notes.test.ts` (10,000 games, damaged file, changed file, Undo, rename, search), `ps1-disc-id.test.ts`.

## Not done
- PSP, NES, N64 headers: no reader. Zip and 7z contents are not read.
- Only `.bin` files under a `.cue` are read, not `.chd` or `.pbp`.
- Not tested on a real card or real game files.
- The note is not shown in the game row, only in search.

## If this breaks, look at
- The window won't open: `scripts/check-start.mjs`, then anything with a top-level `Buffer.` or a `node:` import reached from `src/renderer`.
- A wrong region: the tables `SNES_COUNTRY`, `MEGA_DRIVE_REGION`, `regionOfLetter` in `game-release.ts`, `PREFIX_REGION` in `ps1-disc.ts`.
- A wrong language: `LANGUAGE_CODES` in `game-release.ts`.
- Notes that go missing: `planNotes` in `game-notes.ts` (the rename step).

## Done when (this branch)
- Language, region, version noted in the details when the name or the game says it; "not stated" otherwise: met (`game-release-read.test.ts`, `game-release.test.ts`).
- 10,000 games stay quick: met for the notes plan (`game-notes.test.ts`, names only).
- The "one copy" lines of #382 are not in this branch: they are on `issue-382-one-copy`.
