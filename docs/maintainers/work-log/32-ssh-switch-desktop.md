# 32: Let this computer connect (desktop switch)

## What it does
A tool in the Handheld group, "Let this computer connect". One switch turns SSH on or off on the handheld, for
this computer only. It makes a key once, writes a request file on the card, reads the handheld's answer, and
checks the connection with a 16-digit code that the person compares with Status in RK3326 Studio on the handheld.

## Files
- `src/core/ssh-switch.ts`: key making (ssh-keygen, 0600 or icacls), private IPv4 addresses, host key parsing,
  fingerprint and 16-digit code, the ssh config file (quoted paths, `%` doubled), the check call, view rules.
- `src/core/ssh-switch-flow.ts`: status and needs, turn on and off, check, accept, forget. Per card.
- `src/main/tools/ssh-switch.ts`: joins the steps to the window, the card's busy flag and the ledger. Sessions per drive id.
- `src/renderer/src/tools/ssh-switch/tool.tsx` and `ssh-switch.css`: the page, using the app's own classes.
- `src/core/handheld.ts`: `saveSshRequest` (also removes the old answer in the same write) and `readSshText`.
- `handheld/screens/50-status.sh`: `ssh_status_lines`, shows "This computer may connect: on" from the answer file.
- Tests: `test/ssh-switch.test.ts`, `test/ssh-switch-flow.test.ts`, `test/ssh-switch-tool.test.ts`, `test/handheld-ssh-status.test.ts`.

## Decisions and why
- Our own ssh config file in the app's data folder, read with `ssh -F`. Paths are double-quoted, so spaces work; a
  path with a double quote, a line break or "${" is refused. `%` is written `%%`. The check is `ssh -F … handheld true`.
- Only "on" and "off". No "until a date": the handheld's clock may run behind.
- Every request removes the old answer in the same write. So an answer that is there is newer than the request.
- "Started since the request" compares the handheld's start time by value (different), saved per card. Never "later".
- "Off" reuses the key line already on the card, so it works without ssh-keygen.
- A host key that differs from one saved for the address is shown as a warning and compared; only accept() saves it.
- The 16-digit code (64 bits) is the same in the app and on the Status page; 8 digits could be forged in hours.
- The Status shell checks the answer strictly (six exact lines, IPv4 private range, octets, month and day).

## Not done or not tested
- Screenshots: waiting, on, compare, mismatch, started-no-answer and connected are taken. Changed-key is not.
- The identity path in the config is written `%%`; `ssh -G` shows it unexpanded. Expansion at key load is only
  checked by a real connection, which was not made.
- No real handheld, real sshd or real ssh connection. Commands are faked. HELPER_VERSION stays 0.2.0 (#316).

## If this breaks, look at
- `configValue` and `configText` in `src/core/ssh-switch.ts`: a path that does not quote breaks the check.
- `saveSshRequest` in `src/core/handheld.ts`: it must remove `ssh-answer.txt`, or an old answer shows as new.
- `fingerprintMatch` and `check` in `src/core/ssh-switch-flow.ts`.
- `ssh_status_lines` in `handheld/screens/50-status.sh`: it must agree with `parseAnswer` in `src/core/ssh-access.ts`.

## Checked over a real connection (29 December 2026)
A real sshd in a test workspace, with the same five settings the handheld writes, and the real config, key and copy line of the app in a folder named "real test 100%": refused before the key was added, accepted after, root refused, no key refused, a different host key makes our side hang up. No real handheld.
