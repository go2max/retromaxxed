# 365: The new-cards page, made calm (one main button, one step at a time)

**What it does.** The guided "Set up my new cards" page shows one step at a time, with exactly one green main button per step. The other choices are a quiet link (Use a copy I already have) and **Leave for now**. Each step says how long it takes and whether you can walk away. The handheld step names the slots TF1 and TF2 and the handheld's switch only there. A card turned away gets its reason beside the card that was tried. "Let me decide" shows a short "How it works" list; "Do it for me" hides it. Focus goes to the step's title when a step opens. A guide page was added: docs/guide/set-up-new-cards.md.

**Files.**
- src/core/new-cards.ts: the page model (pageFor), button names (LABEL), times, details, slots, and two state fixes (below).
- src/renderer/src/new-cards/NewCardsPage.tsx and new-cards.css: the page.
- src/renderer/src/App.tsx: "My cards" and "Only a new card for games?" are hidden (not rendered) while the steps are open.
- src/renderer/src/setup/SetUp.tsx: "Leave for now" returns to the start page.
- data/help/new-cards.json: the word entry (its words no longer steal "copy my sd card").
- docs/guide/set-up-new-cards.md, docs/guide/index.md.
- test/new-cards-page.test.ts (new), and updated expectations in new-cards.test.ts, new-cards-main.test.ts, guide-links.test.ts.
No file under src/main/ changed. NEW_CARDS_WRITES_ENABLED stays false.

**Decisions and why.**
- Button names are one constant (LABEL), and texts quote them. A test runs over about 1,000 generated states and fails when a quoted name is not a button on that page.
- The old "Move to a new system" link is gone from the steps; the start page is where "Leave for now" goes.
- Two state fixes found by the walk-through: "Go on" on the handheld step did nothing (next only worked after a finished phase), and "Finish" had no target. Both now work.
- The page no longer names TF1 or TF2 before the card they mean exists.
- A close during a write still shows the app's message box (src/main/index.ts). That box is what blocked the earlier harness: app.close() waited behind it. The harness now stops the app like a crash to test a restart mid-step; the app came back on the same step.
- The help-search red test: the entry's "also" words dropped "copy old card", which matched the phrase. The help-word-links red test: the page file used the same help word twice (error branch); the error heading is plain text now.

**Not done.**
- A card that can't be used is only marked after it was tried. Marking it before (by size or by layout) needs the minimum sizes from the main process; not built.
- The speed comparison is not run by this flow yet (the page says so).
- The place of the TF1 and TF2 slots on the handheld is not written: it is not known here. Needs the owner's handheld.
- Times are from one Mac. Not measured on Windows or Linux.
- Not tried on a real handheld or with real cards (#305).

**Tested.** tsc --noEmit, npm run build, and vitest for help-search, help-word-links, new-cards*, new-cards-page, guide-links, guide-names, game-guide-tool. Pictures: work/365/shots2 (1080 light, 640 dark, 360 for the handheld and compare steps), taken with the practice cards by work/365/walk3.mjs.

**If this breaks, look at.** pageFor() in src/core/new-cards.ts (texts and the one button); the quoted-names test in test/new-cards-page.test.ts; the focus effect and send() in NewCardsPage.tsx; the guidedOpen state in App.tsx.

## Done when (issue 365)

| Line | State | Test or evidence |
|---|---|---|
| A made-up old card becomes two ready cards on test images, Linux, macOS, Windows | not met | Writes are off (NEW_CARDS_WRITES_ENABLED = false); the practice run only; no image comparison |
| A wrong, small, swapped or pulled card is never written; stopping loses nothing | met in the page and state machine | test/new-cards.test.ts, test/new-cards-main.test.ts (existing, still green) |
| A person who never used Terminal gets through with one reader | needs a real device, goes on #305 | not tried |
