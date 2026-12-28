# 146: Game verifier: read errors, and renames that would overwrite

## What it does
The verifier compares each game file with a checksum list and never changes the card. A file that can't be read is reported as "could not be read, the card may have a fault", not as a bad game. A rename to a name that is already taken is refused.

## Files
- `test/game-verify-read.test.ts`: new. Makes the file reads fail (a hook on `open`, inside this test file only) and checks the result says card fault, not bad game.
- Rename refusal was already covered; no new file. Existing tests: `test/rename-game.test.ts` ("refuses a taken name and a name that differs only in capitals"), `test/rename-plan.test.ts` (two refusal tests), `test/rename-change.test.ts` ("refuses a target that is taken").

## Decisions
- The read-error test mocks `node:fs/promises` in its own file, the same way `test/saves-restore.test.ts` does. Real read errors are hard to make on a test machine.
- No app code changed.

## Checked by hand
- Breaking the read-error mapping in `failure()` (`src/core/game-verify.ts`) makes the new test fail. Put back.
- Disabling the taken-name check in `src/core/rename-plan.ts` makes three existing tests fail. Put back.

## Not done or not tested
- The "bad game" check on a real card and the "patched homebrew" label on a real handheld are not tested here.
- The verifier's screen text is not tested.

## If this breaks, look at
`failure()` and `readAt()` in `src/core/game-verify.ts` for read errors; `planRename` in `src/core/rename-plan.ts` for name clashes.
