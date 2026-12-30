# 335: SSH by key on original ArkOS

## What it does
On a system with no `Include` line in `sshd_config` (original ArkOS, OpenSSH 8.0), the SSH stage of the handheld boot script now starts **our own copy** of the SSH service for this start. It uses our own complete settings file, in our own root-only folder, on the same port as the system's service. The system's service is stopped only while ours runs. Undo (or turning SSH off) stops ours and starts the system's service again, but only if it was running before. A system service that was off stays off.

The Include path (dArkOS and newer) is unchanged, except that forwarding is now also turned off in its settings file.

## Files
- `handheld/payload/boot.sh`: the SSH stage. New: `ssh_turn_on_own`, `ssh_write_own_config`, `ssh_own_stop`, `ssh_port_read`, `ssh_port_busy`, `ssh_put_key`. The old body is `ssh_turn_on_include`.
- `test/handheld-ssh.test.ts`: the fake `sshd` now reads the file it is given, and the fake `systemctl` keeps a state. New block "the own copy of sshd" (10 tests, plus a power cut at each of 9 steps, each undone and finished by the next start).
- This note.

## Decisions
- **Test first, then change.** The settings are written to a candidate file and checked with `sshd -t` and `sshd -T` before the key, the service or the port is touched. A busy port is checked before the service is stopped.
- **Journal before change.** Our folder (`sshown`) and our process (`sshrun`, found from the pid file, stopped only when its command line names our settings file) are written in the journal, so undo can take them back.
- **Old names.** `ChallengeResponseAuthentication no` is used in our file. OpenSSH 8.0 knows it and the newer `KbdInteractiveAuthentication`; older releases know only the first.
- **Full path to sshd.** sshd starts itself again on its own, so it must be run by its absolute path. A bare `sshd` fails with "re-exec requires execution with an absolute path" (found on a real start).
- **Port from the system file.** The first `Port` line, or 22.
- **Forwarding off** (`AllowTcpForwarding`, `AllowAgentForwarding`, `GatewayPorts`, `PermitTunnel`, `X11Forwarding`) in both settings files, and checked with `sshd -T`.
- **No SFTP subsystem** in our file: the app only needs the key login.

## Checked
- Fake root, 28 tests in `handheld-ssh.test.ts`: on, off, was-off stays off, port from the file, busy port changes nothing, failed test changes nothing, password still allowed changes nothing, start failure taken back, undo, no host key, power cut at each step.
- Break check: skipping the effective-settings check fails `changes nothing when the effective settings still allow a password`.
- Real `sshd` (OpenSSH 9.6 here, a temporary folder, port 2222, keys made in the temporary folder): starts from our file, listens, our process is the one in the pid file, a password login is refused before any prompt (the server offers only public keys), turn-off stops it and removes the folder and our key line. The busy port is found through `/proc/net/tcp` (checked with the function alone, since the test root uses its own marker).
- Option names checked against OpenSSH 8.0 source (`servconf.c` at V_8_0_P1).

## Not done or not tested
- **A key login as user `ark` was not tested**: this machine has no `ark` user, and no accounts were created. That is the card check (#305).
- The answer file was not written in the real run: the container has no default route, so the address could not be read. The stage says so in the list of changes.
- Our copy listens on all addresses, not only 127.0.0.1 (the settings file has no `ListenAddress`; the system's own `ListenAddress` lines are not copied).
- Existing SSH sessions are not closed when our copy is stopped.
- With more than one `Port` line in the system file, only the first is used.

## If this breaks, look at
`ssh_turn_on_own` in `handheld/payload/boot.sh` (the steps and their notes in `handheld-changes.txt` on the card), `ssh_port_busy` (the `/proc/net/tcp` match), and `ssh_own_stop` (the process check). A failed start says why in the card's list of changes.
