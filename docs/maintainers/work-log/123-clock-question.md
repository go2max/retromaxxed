# 123 Clock question on the card's Overview

**What it does.** When a card with a games partition is opened, the Overview asks one calm question: match the handheld's clock and time zone to this computer. "Yes, match it" opens the Handheld page with the existing clock warning (with Go to Backup first). The existing save then writes the zone and the clock together, so one Undo in History gives back both. "Not now" hides the question until the card is taken out. "Don't ask for this card" is kept on this computer, per card, and can be turned back on under Clock on the Handheld page.

**Files.**
- `src/core/clock-match.ts`: when to ask, the zone check, the sentence, the time text.
- `src/core/clock-asks.ts`: the "don't ask" list (card fingerprints), read and written with a read-back check.
- `src/main/handheld.ts`: two handlers, `handheld:clock-ask-get` and `handheld:clock-ask-set`. The file is `clock-asks.json` in the app's data folder, never on the card.
- `src/preload/handheld-api.ts`: the two calls.
- `src/renderer/src/handheld/ClockMatch.tsx`: the line on the Overview.
- `src/renderer/src/handheld/useHandheld.ts`, `HandheldTab.tsx`, `Report.tsx`, `handheld.css`: the match start, the Don't-ask setting, the saved line.
- `test/clock-match.test.ts`.

**Decisions.**
- The window sends only the card id and a yes or no. The zone comes from the computer's own zone list, never from the window.
- A zone is offered only when the list has it, it is not UTC or Etc/..., and the system resolves it to the same name (aliases are refused). Otherwise only the clock is asked for, and the line says the zone must be chosen.
- "Don't ask" is keyed by the card's sizes (the same fingerprint the card folders use). A card with no sizes cannot be remembered, so it is never asked about.
- Nothing is asked for a sample card, a card without an EASYROMS or EEROMS partition, while a job runs, or when the computer clock is before 1 Jan 2025 (`CLOCK_FLOOR_MS`). That date is a fixed floor, not a build date: the app has no build date to read.
- If the handheld app is not on the card, the line asks whether to add it, with "See it on GitHub" beside it. Our software never goes onto a card without a question in that place (owner's rule). The link opens the exact commit this copy was built from (`src/core/source-link.ts`, filled in by `electron.vite.config.ts`); a copy built by hand opens the project page.
- Opening a card only reads it: `readHandheld` is called with `refreshThemes: false`. A test compares every file before and after.

**Not done or not tested.**
- The Undo of the combined save is covered by the existing save history, not by a new test here.
- No test on a real handheld. The clock is set only at the next start, which can't be checked here.

**If this breaks, look at.** `clockAsk()` in `src/core/clock-match.ts` for the rules. `ClockMatch.tsx` for what is hidden. `setDontAsk` and `startMatch` in `useHandheld.ts` for the buttons. `clock-asks.json` in the app's data folder if "Don't ask" is not kept.
