# 92 Copy fallback when the browser cannot open

**What it does.** When the form cannot open in the browser, the review screen now copies the same report text to the clipboard and says so in one calm sentence. If the clipboard also refuses, it says to select the text above and copy it by hand. The sentence never says anything was sent.

**Files.**
- `src/core/device-report.ts`: `copyText` (copies with an injected writer, never throws) and `browserFallbackNote` (the sentence).
- `src/renderer/src/DeviceReport.tsx`: `browserFallback()` runs on a `failed` result and on a thrown error. `copy()` uses `copyText` too.
- `test/device-report.test.ts`: four new tests under "browser fallback".

**Decisions.**
- The "too long" case (`refused`) still says "Use Copy instead". It is not a browser failure, and the link builder already copies the whole report when answers are left out.
- The clipboard writer is passed in, so the tests do not need Electron.
- Nothing else changed. The earlier #292 work already had the form link, scrubbing, the review and the Copy button.

**Done when, and how it was checked** (this is the text for the pull request, not opened because of the owner's rule):

| Done when | Status | Test or check |
|---|---|---|
| An unknown DTB leads to a browser form with the hash and file name filled in | met | `opens the built address with a fake opener, never the real one`; `keeps every answer in the link when it fits` |
| Nothing is sent until the user presses submit on GitHub | met (by design, code read) | The app only calls the opener with a GitHub address; `uses only the fixed project address` |
| The report has no computer user name, full local paths or Wi-Fi details | met for names and paths; Wi-Fi is never read | `removes the computer user name, host name, home folder and drive letters...` |
| If the browser cannot open, the report can still be copied | met now | `copies the same report text when the browser refuses to open`; `says to copy by hand when the clipboard also fails, without throwing` |
| A recognised DTB does not prompt for a report | met | `does not prompt for a known screen, a sample, a games-only card or no hardware file` |

Real-device lines for #305: none for this issue.

**Not done or not tested.**
- The browser was not really blocked in the app. The screenshot forced the `failed` result in a screenshot-only build (the built bundle was patched, then rebuilt clean). A sample card was also given an unknown hardware file, and its unknown-file check was skipped in that same build. The real app keeps both checks.
- Light and dark were looked at at 1080px and 640px. At 640px the review fits (section 602px in a 630px window, no sideways scroll).

**If this breaks, look at** `browserFallback` in `src/renderer/src/DeviceReport.tsx` (what runs after a failed open) and `browserFallbackNote` and `copyText` in `src/core/device-report.ts`.
