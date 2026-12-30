# 127: Keep saves in step over Wi-Fi (Compare saves)

**What it does.** Saves and games over Wi-Fi > Compare saves looks at each save on the handheld and on this computer.
Each save gets one answer: the same; newer on the handheld (copied here); newer on this computer (put on the handheld); or changed on both sides (the person picks, nothing is preselected).
Nothing changes until one **Yes** after a preview. Undo puts the kept save back.

**Files.**
- `src/core/handheld-wifi-compare.ts`: the answers, the game check, the guarded put, Undo, the look and the go, the ssh write link.
- `src/core/handheld-wifi-saves.ts`: two optional fields per save, `common` (both sides' last same checksum) and `current` (the computer's own). Exports for the shared lock and writers.
- `src/main/tools/handheld-wifi-saves.ts`: actions compare-look, compare-go, compare-undo, compare-list. Pairing is one helper now, shared with Look.
- `src/renderer/src/tools/handheld-wifi-saves/compare-part.tsx` (+ `.css`), third part on the same screen.
- Help: `data/help/wifi-saves.json`. Guide: `docs/guide/compare-saves-wifi.md`. Tests: `test/handheld-wifi-compare.test.ts`, `test/handheld-compare-fake.ts`.

**Decisions and why.**
- Checksums only, never clocks. "Last common state" is the checksum at the last copy or put.
- A put runs: game check (`ps -o comm=`; can't tell means running), check the save, keep it on the computer and read it back, write the record, write a hidden temp name in the same folder, check it, check the save again and the game again, `mv -f`, check the result. Only a plain file at the target is replaced.
- No hard links anywhere (exFAT/FAT32). Our own temp names are the only thing removed on the handheld.
- An empty save on the handheld is still kept before it is replaced.
- Save states left out unless ticked. Limits: 400 saves in one list, 500 checksums per look.

**Not done or not tested.**
- Not tested on a real handheld. The real-link test uses a local sshd with `ln` failing in PATH, and `retroarch` is a copy of `sleep`.
- The list of emulator names (`EMULATOR_PROCESSES`) is short. A game in another program could be missed.
- "Newer on this computer" needs a computer-side change. Only Undo makes one today, and it moves the computer's side to the kept save. A put-back from another screen does not update the common state, so a save changed there shows as "changed on both sides".
- A temp file left by a dropped cleanup stays on the handheld (hidden, `.name.xxxxxxxx.tmp`).
- Pictures show the empty and "stop" states only (no paired handheld here, so no preview list).

**Tested.** `test/handheld-wifi-compare.test.ts` (23 tests, incl. a drop before and after every call of every step, 42 cases; the real sshd run with `ln` failing), the house checks, tsc, build. Not tested: a real handheld.

**Done when (issue #127 "keep saves in step" part).**

| Line | Result | Test |
|---|---|---|
| One file and one setting read, changed and restored over Wi-Fi | Met for a save (put and Undo) | "Undo puts the kept version back"; real sshd test |
| Turning Wi-Fi off mid-copy leaves the original intact | Met in the fake and the real link: old or new save, never half | "a dropped connection at every step" |
| Wrong clock | Met: answers follow contents | "a wrong clock changes nothing" |
| Both sides changed: person chooses | Met, nothing preselected | "a both-changed save goes the way the person chose" |

**If this breaks, look at…** `replaceOne` in `src/core/handheld-wifi-compare.ts` (the steps are numbered in its comment). A wrong answer: `answerOf` and `computerSideOf`. A save left behind: `keepVersion` and the records under `handheld-wifi/writes/`.
