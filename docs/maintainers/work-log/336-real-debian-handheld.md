# 336: Test the handheld app on a real Debian system

**What it does.** `scripts/handheld-real-debian/run.sh` builds a Debian bookworm root (dArkOS is built on Debian), runs the
handheld app in it with systemd-nspawn, and checks install, a second install, every setting value in
`data/handheld-settings.json`, SSH on and off with real key logins, removal, and that the whole root matches the start.
Runs by hand or on the "handheld tests" label (`.github/workflows/handheld-real-debian.yml`). About 2 minutes.

**Files.** `scripts/handheld-real-debian/` (run.sh, ssh-check.sh, systemctl-stand-in.sh), the workflow,
`test/handheld-real-debian-build.test.ts`. Fixes in `handheld/app.sh`, `handheld/payload/boot.sh`, `docs/handheld-helper.md`.

**Decisions.** systemd cannot run as PID 1 in the container, so systemctl is a stand-in (enable, disable, is-enabled, and
ssh.service, which runs the real sshd). SSH is tested on 127.0.0.1 in the container's own network, so port 22 of the test
host is not used. The button screens need a gamepad, so `install_all` and `remove_all` are called directly.

**Found and fixed.**
1. Removal left `/etc/systemd/system/emulationstation.service.wants/` behind. Install now journals it.
2. `sshd -t` refuses to run without `/run/sshd`, which is empty after each start. The SSH switch makes it first.
3. Removal left `ssh-request.txt`, `ssh-answer.txt` and `handheld-changes.txt` on the card. Removal now deletes them.

**Done when**

| Line | Result | Test |
| --- | --- | --- |
| Install and remove leave the system identical, apart from listed files | Met in the container (systemctl stand-in) | run.sh "remove puts the whole root back" |
| Real SSH login by key works; password refused, while it is on | Met on 127.0.0.1 (root key login refused too) | ssh-check.sh "SSH on" lines |
| A unit that takes too long is found | Not met: only `systemd-analyze verify` ran | none |

**Not tested.** Ubuntu 19.10-like root and an sshd without `Include`; power cut at each journal step; unit time limits under
real systemd; buttons, screens and sound (real handheld, see #305).

**If this breaks, look at** run.sh section 7 (its diff shows the exact line), then the journal in `install_payloads` and
`remove_all` (handheld/app.sh), then `ssh_turn_on` (boot.sh).
