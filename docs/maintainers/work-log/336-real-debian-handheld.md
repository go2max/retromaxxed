# 336: Test the handheld app on a real Debian system

**What it does.** `scripts/handheld-real-debian/run.sh` builds a Debian bookworm root, runs the app in it with
systemd-nspawn, and checks: install and a second install; every setting value; an sshd without `Include` (imitated, see
below); power cuts after every journal line of install and at every SSH step, each followed by the start stage, removal
and a compare of the whole root; SSH on and off with real key logins; and unit time limits in a real systemd boot.
Runs by hand or on the "handheld tests" label (`.github/workflows/handheld-real-debian.yml`). About 6 minutes.

**Files.** `scripts/handheld-real-debian/`: `run.sh` (driver), `lib.sh`, `power-cut-case.sh`, `ssh-check.sh`,
`unit-check.sh` (runs in the booted container), `systemctl-stand-in.sh` (used only for install and removal, not the boot).
Fixes: `handheld/app.sh`, `handheld/payload/boot.sh`, `docs/handheld-helper.md`, `src/core/handheld.ts` (0.3.0).

**Decisions.** The power-cut hooks need a test root, so the cut cases use the root `/.` (`/` gives `//` paths that the
app refuses). The install and SSH runs use the real root. An old Ubuntu was not built: the "old sshd" is the same
Debian root with the Include line and `sshd_config.d` removed. This is an imitation.

**Found and fixed.**
1. Removal left `emulationstation.service.wants/` behind. Install now journals it.
2. `sshd -t` needs `/run/sshd`, which is empty after a start. The SSH switch makes it first.
3. Removal left the SSH request, answer and change notes on the card. Removal deletes them now.
4. A power cut while writing a file left a temp file. Removal now deletes temp files.

**Done when**

| Line | Result | Test |
| --- | --- | --- |
| Install and remove leave the system identical | Met (all steps, incl. cuts) | run.sh "remove puts the whole root back" and "power cut" lines |
| Real SSH key login works; password refused while on | Met on 127.0.0.1 | ssh-check.sh "SSH on" |
| A unit that takes too long is found | Met in a real systemd boot | unit-check.sh: "ended at its limit" |

**Not tested.** Ubuntu 19.10 itself; buttons, screens, sound (real handheld, #305, not edited).

**Not run on GitHub yet.** The workflow has the same script and pinned actions, but has not run on GitHub.

**If this breaks, look at** the "power cut" lines in run.sh's report, then `journal` in app.sh and boot.sh, then
`ssh_turn_on` in boot.sh.
