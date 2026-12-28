# 57: Bulk metadata editor: checks on typed choices

## What it does
The edit-details screen checks what the person types before a preview is allowed: genre length, players, year, and rating from 0 to 5 stars. It also decides whether leaving the console asks first (any chosen field, or a preview on screen).

## Files
- `src/renderer/src/tools/edit-details/fields.ts`: the checks and the `Fields` types, moved out of `tool.tsx` so they can be tested without drawing the screen. No behaviour change.
- `src/renderer/src/tools/edit-details/tool.tsx`: imports those checks.
- `test/edit-details-fields.test.ts`: new. Rating limits and messages, leave-alone case, the "unsaved" test.
- `test/edit-details.test.ts`: the rejected-rating test now also checks the reason text.

## Decisions
- Moved only the types and checks. The rest of the screen stays where it was.
- The main process already checks every value again (see `src/core/edit-details.ts`), so the screen check is for the message the person sees early.

## Not done or not tested
- "Closing with unsaved changes asks first": the `window.confirm` call itself is not tested (no screen tests in this repo). The test covers the rule that decides when to ask (`hasFields`). The preview part of the rule is still written inline in `tool.tsx`.
- The handheld check ("title and favourite show on the handheld") needs a real card.

## If this breaks, look at
`fields.ts` first (rating limit in `isStars`, messages in `validateFields`). Then the `switchConsole` function in `tool.tsx`.
