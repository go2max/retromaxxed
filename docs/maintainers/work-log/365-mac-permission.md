# 365: Say when a Mac did not let the app use the card

**What it does.** On a Mac, macOS asks once whether RK3326 Studio may use removable volumes (SD cards). If the answer was no, the card cannot be opened, and the password prompt used to fail with "Operation not permitted". Now the app opens the card once before any administrator prompt. If macOS says no (EPERM), nothing starts, and the page says so, with a button to System Settings at Removable Volumes. Nothing is written.

**Files.**
- `src/core/flash/mac-access.ts`: the one open check (Mac only, valid drive id only, opens the raw disk read/write and closes it at once).
- `src/core/flash/mac-access-words.ts`: the sentence, the button label, the Help id and the one fixed settings address.
- Check before the launch: `src/core/flash/index.ts` (flash), `src/core/flash/format.ts` (format), `src/main/helper-job.ts` (copy and composed system card; new `cardId` argument).
- EPERM as its own reason: `src/core/flash/write.ts` (flash and composed write), `src/core/flash/copy-helper.ts` (copy read), `src/core/flash/compose-write.ts`.
- Guided set-up: `src/core/new-cards.ts`, `src/main/new-cards.ts`. Page: `src/renderer/src/move/MacSettingsButton.tsx`, `NewCardsPage.tsx`, `StepWrite.tsx`, `text.ts`.
- Opening the settings: `src/main/index.ts` (`links:removable-settings`, constant only), `src/preload/index.ts`.
- Build: `electron-builder.yml` (extendInfo key), `.github/workflows/package.yml` (Info.plist grep in the Mac smoke test).
- Help: `data/help/problems-tools.json` (`problem-mac-removable-volumes`). Guides: games card, new system card, set up new cards.

**Decisions.**
- The check opens the raw disk with `r+` and closes it, so macOS asks its question before the password. EACCES, EBUSY, other errors and success all go on.
- Off macOS, and for ids that are not Mac drive ids, nothing is opened.
- Page wording says "then try again", not "press the button again", because the flash page has no button of that name.
- The settings button is shown from the page state (failed step with the permission sentence), so no new state field was added.

**Not done or not tested.**
- No real Mac and no visual check of the button. The question, the password order and the Settings page are not seen. See #305.
- Format job: its helper runs sfdisk and mkfs, not an open of the card, so an EPERM inside it is not given its own reason. The check before its launch does cover it.
- Composed-card EPERM mapping is covered by the shared write path, not by a composed-card test.
- Windows and Linux: the check does nothing there (unit test). Job-level Windows tests were not written, because a Linux test folder cannot give a drive-letter job path.

**Done when (issue text is for the guided set-up; this branch was given the Mac permission task):**
| Item | State | Test |
|---|---|---|
| Check before any helper start, all four jobs | met (format and flash, copy and composed via runHelperJob) | flash-helper "macOS", format "macOS", helper-job "macOS", mac-access |
| Order: question before password | met | flash-helper, helper-job, format ("open ... launch") |
| EPERM: no helper, no password | met | same |
| Helper EPERM is its own reason | met for flash, composed write, copy; format not (see above) | mac-access "helper", copy-unmount EPERM |
| Words and settings button | met | move-text, new-cards, mac-access "words" |
| Info.plist key | met in config and smoke test | mac-access "build" |
| Help entry and guide lines | met | help-coverage, guide-names |
| Needs a real Mac (#305) | question, settings page, built Info.plist | not tested here |

**If this breaks, look at** `checkCardAccess` in mac-access.ts (what counts as EPERM), and the four call sites listed above: a missing call there lets the password prompt come first.
