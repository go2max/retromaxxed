# Safe files: what VirusTotal's free service allows

Safe Files asks VirusTotal about a file's checksum before the file goes on a card. This page says what the free public service allows, and what the app does to keep inside it.

## The rules we keep to

Read on 29 December 2026 from VirusTotal's own page, [Public vs Premium API](https://docs.virustotal.com/reference/public-vs-premium-api). Its key sentence:

> The Public API is limited to 500 requests per day and a rate of 4 requests per minute.

The same page also says the Public API must not be used in commercial products or services, and must not be used in business workflows that do not contribute new files. It also says one person may not register several accounts to get more.

## What the app does, against each rule

| Rule | What the app does | Where |
|---|---|---|
| 4 requests a minute | Each request takes one of 4 slots in the last minute. At 4, it waits or says "Couldn't ask (free limit reached)". | `FREE_LIMITS`, `gate()` in `src/core/safe-files.ts` |
| 500 requests a day | Counted per local day. At 500, it stops until local midnight. | same |
| Requests counted before they are sent | A slot is counted before each request, so a request that fails or hangs still uses it. | `checkOne()` in `src/main/safe-files-service.ts` |
| One at a time | Checks run one after another, so two checks at once cannot both pass the limit. Saves of the queue also run one after another. | `turn()` and `save()` in the same file |
| Not for commercial products | The app is free software (GPL-3.0, see `LICENSE`). It is for one person's own cards. | `LICENSE` |
| Not for business workflows that add no files | The app does not upload files. It asks about a checksum a person chose to check, for their own cards. The app is not a business workflow. This is a judgment; see below. | this page |
| One key per person | The person types their own free key. The app never shares one and never makes accounts. | `src/main/safe-files-keys.ts` |

## What is sent

- Only the SHA-256 of one file, in the address of one GET request, to `www.virustotal.com`.
- Never the file, its name, its folder, or the card.
- Only after the person has said yes, and only with their own key.
- Redirects are refused. Answers over 256 KB are refused. A request times out after 15 seconds.

## When the app does nothing outside these rules

- No key, no yes, or no internet: nothing is sent. The app says "Not checked".
- A limit reached: the app waits (for a program) or marks the file later (for a game or archive). It never asks more than the limits allow.
- Without a key, the app only opens the file's VirusTotal page in the browser after a click.

## Open question for the maintainers

The page says business workflows that add no new files are not allowed. Safe Files is a checksum lookup for a person's own cards, so we read it as personal use. If the project ever has a business or school user, or is sold, this page needs a new reading first.

## How this was checked

- The limits are tested: `test/safe-files.test.ts`, `test/safe-files-service.test.ts`.
- The concurrency rule (no more than 4 requests in one minute, even with 6 checks at once): `test/safe-copy-both-ways.test.ts`, "six checks at the same time reach the server at most four times in a minute".
- No test reaches VirusTotal. Tests use a local server.
