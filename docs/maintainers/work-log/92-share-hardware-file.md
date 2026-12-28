# 92 Share a hardware file report

**What it does.** When a card's hardware file is not recognised, the Handheld section and the Hardware tab offer "Tell the project about this handheld". It opens a review of the report: file names, sizes, SHA-256, the screen fingerprint, the names inside each file, the system found (or "unknown") and the app version. The person can change any line, answer four optional questions (seller, board text, screen works, speaker works), then press "Open the form in the browser" or "Copy". The app sends nothing. GitHub posts are public, and the person presses Submit there.

**Files.**
- `src/core/device-report.ts`: the draft, scrubbing, the field choice and the link builder. Pure, no Electron.
- `src/main/device-report.ts`: checks what the window sends and opens the link through an injected opener.
- `src/main/index.ts`, `src/preload/index.ts`: the two calls (`links:report-device`, `links:device-context`).
- `src/renderer/src/DeviceReport.tsx`: the review screen. `Report.tsx` uses it and `needsDeviceReport` for both places.
- `test/device-report.test.ts`: 23 tests.

**Decisions.**
- The address is built only in the main process from a fixed base. The window sends field texts, each at most 3000 characters, and the main process refuses unknown keys or a link over 7000 characters.
- If the link would be too long, the short answers go in the link, the rest is left out, and the full report is copied to the clipboard. The screen says which answers were left out.
- The app's own text (file names, names inside the file, system, version) is scrubbed: characters outside letters, digits and simple punctuation become "?", and the computer's user name, host name and home folder name are replaced with "[removed]". Answers the person types are never changed.
- The prompt now also hides on games-only cards and on cards with no hardware file. It was already hidden on the sample card and known screens. The Hardware tab used to show the button on every card; it now follows the same rule.
- A file that could not be read says so ("could not be read", "cut off", etc.), never "none" or blank.

**Not done or not tested.**
- Nothing was opened in a browser. The opener is replaced in tests.
- The form's required fields (device name, firmware, the two dropdowns when unanswered) are left for the person on GitHub.
- The screenshots used a build copy in which the sample card was treated as an unknown screen. The source was not changed for that.
- Wi-Fi names are not in the report because the app does not read them. Serial numbers are not read either.

**If this breaks, look at** `chooseFormFields` and `MAX_FORM_URL` in `src/core/device-report.ts` (links too long), `openDeviceForm` in `src/main/device-report.ts` (refused or failed opens), and `needsDeviceReport` in the same core file (when the prompt shows).
