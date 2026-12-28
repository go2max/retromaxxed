# Issue 24: Image checksum verifier

- PR: (draft, into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/os-image.ts`, `src/core/hash-gate.ts` (new), `src/main/move.ts`, `src/main/move-state.ts`, `src/core/move-types.ts`, `src/core/systems.ts`, `src/preload/index.ts`, `src/renderer/src/move/StepSystem.tsx`, `src/renderer/src/move/MoveFlow.tsx`, `src/renderer/src/move/text.ts`, `src/renderer/src/move/useMove.ts`, `test/os-image.test.ts`

## What it does
Move to a new system, step 3. The person types or pastes a hash the project published. The app reads the file once, with progress, and says whether it matches.
- Types: SHA-256 and SHA-1 by default. MD5 only when the registry publishes nothing else, and it always says it catches a bad download, not a tampered one.
- The type follows from the length of the value. A wrong length is said plainly.
- The value is checked against the .img, the downloaded file, or both when the registry doesn't say. The result names the file that matched and shows all three hashes of each file to compare by hand.
- A mismatch blocks writing for that file. It can't be overridden. A file never compared can go on only after the person ticks that it is not checked.
- Before writing, the image must still have the same size, time and SHA-256 as when it was checked. The file is read before the busy flag is taken.

## Decisions and why
- The registry has no hash values, only the type and what it covers. So the value always comes from the person.
- Comparison is re-run on each Compare press instead of trusting the stored check: the file may have changed.
- The write gate lives in `src/core/hash-gate.ts` as pure functions, so the tests use the same rules as the write.
- Cancel: the Cancel button called `move:cancel-job`, which had no handler. It now stops the running check or compare.
- Not held as busy: comparing and the pre-write re-read run outside the busy flag (issue 10 in the review list).

## Not done or not tested
- Not tested: the IPC handlers in `move.ts` themselves. The rules they call are tested; the wiring was checked in the real app on the practice image.
- The pre-write re-read of a large image has no progress bar; the window waits for it.
- Two files with no registry hint are read in two passes (archive, then .img), not one. Each pass computes all three hashes.
- Not done: the hash of a real download, a real archive from a publisher, and a real card. No handheld and no card writing were used.

## If this breaks, look at
- Writing is refused with "not checked" or "does not match": `hashGate` in `src/core/hash-gate.ts`, and `move:hash-check` in `src/main/move.ts`.
- Step 3 stays on Next: `stepDone` case 3 in `src/renderer/src/move/MoveFlow.tsx`.
- A correct file shows "changed": `sameFile` and the `image-changed` check in `move:write`.
- Comparison text: `compareTyped` and `parseTypedHash` in `src/core/os-image.ts`.
