# 32: Let this computer connect (desktop switch)

## What it does
A tool in the Handheld group, "Let this computer connect". One switch turns SSH on or off on the handheld, for
this computer only. It makes a key once, writes a request file on the card, reads the handheld's answer, and
checks the connection with a short code that the person compares with the handheld's Status page.

## Files
- `src/core/ssh-switch.ts`: key making (ssh-keygen, 0600 or icacls), private IPv4 addresses, host key parsing,
  fingerprint and short code, the exact ssh argument list, command quoting, view rules.
- `src/core/ssh-switch-flow.ts`: the steps: status and needs, turn on/off, check, accept, forget. Injected card,
  commands, folder and clock, so tests need no network.
- `src/main/tools/ssh-switch.ts`: joins the steps to the window, the card's busy flag and the ledger.
- `src/renderer/src/tools/ssh-switch/tool.tsx` and `ssh-switch.css`: the page.
- `src/core/handheld.ts`: `saveSshRequest` and `readSshText`, narrow exports beside the settings write.
- `handheld/screens/50-status.sh`: `ssh_status_lines`, shows "This computer may connect: on" from the answer file.
- Tests: `test/ssh-switch.test.ts`, `test/ssh-switch-flow.test.ts`, `test/handheld-ssh-status.test.ts`.

## Decisions and why
- Only "on" and "off". No "until a date": the handheld's clock may run behind.
- The key is made once, in the app's data folder. The person's own ~/.ssh is never read or changed.
- Without an answer from the card, the short code must be compared by the person. With an answer, the fingerprint
  must match, or the check stops.
- A changed host key stops the check and asks for a new comparison. It is never accepted quietly.
- "Connected" is only said after the fixed ssh call passes in this session.
- The "could not be set up" line counts only when the handheld started after our request (ssh-state.json).
- The Status page shell does its own strict checks (six exact lines, IPv4 private range, month and day), since the
  card can be edited by hand.

## Not done or not tested
- Screenshots of the states the sample card cannot reach: waiting, on, code comparison, mismatch.
- No real handheld, no real sshd, no real ssh connection. Everything is faked.
- The tool layer (`src/main/tools/ssh-switch.ts`) is not unit tested: it imports Electron. Its logic is in the flow.
- HELPER_VERSION stays 0.2.0 (raised in #316, not yet shipped).

## If this breaks, look at
- `fingerprintMatch` and `makeFlow().check` in `src/core/ssh-switch-flow.ts`.
- `ssh_status_lines` in `handheld/screens/50-status.sh`: it must agree with `parseAnswer` in `src/core/ssh-access.ts`.
- `ensureKey` and `restrictPrivate` in `src/core/ssh-switch.ts`: a key that is not private stops the setup.
