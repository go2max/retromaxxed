# 32: Let this computer connect by SSH key (handheld side)

## What it does
The handheld side of "Let this computer connect". Only the rules and the handheld's start stage are here. The desktop
switch and the connect step come later.

- The desktop app writes a request file on the card (`roms/rk3326-studio/ssh-request.txt`): the wish (on, off, or on
  until a date) and one ed25519 public key.
- At each start, after EmulationStation, the handheld reads it. "On" adds our key line for user `ark`, writes our own
  sshd settings file, tests the whole configuration with `sshd -t`, checks the effective settings, then restarts
  `ssh.service`.
- It writes an answer file (`roms/rk3326-studio/ssh-answer.txt`): state, address, port, the host key's fingerprint, day.

## Files
- `src/core/ssh-access.ts`: the request and answer rules (pure, no disk).
- `test/ssh-access.test.ts`: 30 tests on those rules. Keys are made at run time.
- `handheld/payload/boot.sh`: the SSH stage (`apply_ssh` and helpers), its journal kinds (`sshkey`, `sshdir`,
  `sshconf`, `sshsvc`) in `allowed_entry` and `undo_entry`, and the `undo` command.
- `test/handheld-ssh.test.ts`: 30 tests against a fake root, with fake sshd, systemctl, ip and ssh-keygen.

## Decisions and why
- The stage runs after EmulationStation (`after_stage`), so it can't hold up the start.
- Our settings are in our own file in `sshd_config.d`, read through the system's Include line. The system's
  `sshd_config` is never edited. Without the Include line, or without the folder, nothing is done.
- Password login off, no root login, only user `ark`. Checked with `sshd -T`, not taken on trust.
- A failed test or a failed effective check takes everything back and leaves SSH off.
- `authorized_keys` gets one marked line. Undo removes only that line. A file the stage made is removed when empty.
- The service: `was-off` is stopped on undo; `was-on` is restarted once after the settings are back.
- Journal lines are written before each change, so a power cut can be taken back or finished.

## Not done or not tested
- Not run on a real handheld or with a real `sshd`: neither is installed here. `sshd -t` and `sshd -T` are faked.
- Host keys are not regenerated. If images share host keys, a fingerprint proves little. Needs a real check.
- ArkOS facts are not confirmed from source (its repository clone had no files).
- Undo of a key line leaves a stray break if someone appended lines after ours (rare).

## If this breaks, look at
- `apply_ssh` and `ssh_turn_on` in `handheld/payload/boot.sh`, and the `sshkey`/`sshsvc` cases in `undo_entry`.
- `ssh_effective_ok`: it decides whether SSH stays on.
- The answer file format: `parseAnswer` in `src/core/ssh-access.ts` must match `ssh_write_answer`.

**Changed in review.**
- One key at a time: a request with a new key first takes back the key of the computer before, so an old computer can't keep connecting. Keys the owner added by hand stay.
- "Password login is off" is asked for user ark from another computer (`sshd -T -C`), so a Match block counts, and the second way to type a password must be off too.
- It looks for an address for up to 16 seconds, because Wi-Fi connects after the menu is up. The start unit's time limit is now 90 seconds, for the volume, the Wi-Fi check and this together.
- A system without the parts it needs (no `Include` line, so OpenSSH older than 8.2) gets one line in the list of changes. ArkOS itself is likely one of these; not confirmed on a card.
- `HELPER_VERSION` is 0.2.0. Raise it whenever `handheld/` changes and a new download goes out, or cards keep the older handheld app without being asked.
- "Until a date" depends on the handheld's clock. A handheld without a battery-backed clock can run behind, so SSH would stay on longer. Don't offer it in the window without the clock setting.
