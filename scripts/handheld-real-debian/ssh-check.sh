#!/bin/bash
# RK3326 Studio: the SSH switch, checked with a real sshd and real key logins. Runs INSIDE the test container (see
# run.sh, section 7). The container has its own network, so sshd listens on 127.0.0.1 only and nothing on the test
# host is touched. The keys and the test password live in the test's work folder and are thrown away with it.
#
# Steps: the request asks for SSH on -> the after stage turns it on -> a key login works, a password login is refused
# (even with the right password), a key login as root is refused -> the request asks for SSH off -> the after stage
# turns it off -> the key login is refused.
set -u
KEYS=/rk3326-shimlog/keys
CARD=/roms/rk3326-studio
REQ="$CARD/ssh-request.txt"
BOOT=/usr/local/bin/rk3326-studio-boot
AUTH=/home/ark/.ssh/authorized_keys
FAILS=0
ok() { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILS=$((FAILS + 1)); }
expect() { # text, expected exit (0 or nonzero), command...
  local text="$1" want="$2"; shift 2
  "$@" >/dev/null 2>&1; local rc=$?
  if { [ "$want" = 0 ] && [ "$rc" = 0 ]; } || { [ "$want" != 0 ] && [ "$rc" != 0 ]; }; then ok "$text"; else bad "$text (exit $rc)"; fi
}

ip link set lo up 2>/dev/null
mkdir -p "$KEYS" && chmod 700 "$KEYS"
ssh-keygen -q -t ed25519 -N '' -f "$KEYS/ark" -C test-ark
ssh-keygen -q -t ed25519 -N '' -f "$KEYS/root" -C test-root
PUB=$(cut -d' ' -f1,2 "$KEYS/ark.pub")
# A password for ark, for this test only. It is typed by the test, never written to a file that outlives the run.
TESTPASS=$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 16)
# chpasswd and usermod rewrite the account backups (passwd-, shadow-); they are saved here and put back at the end.
cp -a /etc/passwd- /etc/shadow- "$KEYS/"
echo "ark:$TESTPASS" | chpasswd
ASKPASS="$KEYS/askpass.sh"
printf '#!/bin/sh\nprintf "%%s\\n" "$RK3326_TEST_PASS"\n' > "$ASKPASS" && chmod 700 "$ASKPASS"
mkdir -p /root/.ssh && chmod 700 /root/.ssh && cut -d' ' -f1,2 "$KEYS/root.pub" > /root/.ssh/authorized_keys
SSHOPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=no -o ConnectTimeout=5 -o LogLevel=ERROR)

# The desktop app's request: format, wish, key. Written the way the desktop app writes it.
printf 'format=1\nwish=on\nkey=%s\n' "$PUB" > "$REQ"
"$BOOT" after
expect "SSH on: the boot's after stage ran and sshd is listening" 0 bash -c 'ss -ltn 2>/dev/null | grep -q "127.0.0.1:22 " || ss -ltn | grep -q ":22 "'
expect "SSH on: key login as ark works" 0 ssh -i "$KEYS/ark" -o PreferredAuthentications=publickey "${SSHOPTS[@]}" ark@127.0.0.1 true
expect "SSH on: password login as ark is refused, even with the right password" 1 \
  env SSH_ASKPASS_REQUIRE=force DISPLAY=:0 SSH_ASKPASS="$ASKPASS" RK3326_TEST_PASS="$TESTPASS" \
  ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password "${SSHOPTS[@]}" ark@127.0.0.1 true
expect "SSH on: key login as root is refused" 1 ssh -i "$KEYS/root" -o PreferredAuthentications=publickey "${SSHOPTS[@]}" root@127.0.0.1 true
expect "SSH on: our key line is in ark's authorized_keys" 0 grep -qxF "$PUB rk3326-studio" "$AUTH"
expect "SSH on: sshd's own test passes" 0 sshd -t

# Off
printf 'format=1\nwish=off\nkey=%s\n' "$PUB" > "$REQ"
"$BOOT" after
expect "SSH off: key login as ark is refused (sshd is stopped)" 1 ssh -i "$KEYS/ark" -o PreferredAuthentications=publickey "${SSHOPTS[@]}" ark@127.0.0.1 true
expect "SSH off: our key line is gone from authorized_keys" 1 grep -qF "rk3326-studio" "$AUTH"
expect "SSH off: our sshd settings file is gone" 1 test -e /etc/ssh/sshd_config.d/90-rk3326-studio.conf
expect "SSH off: the desktop answer says off" 0 grep -qx 'state=off' "$CARD/ssh-answer.txt"

rm -f "$KEYS/ark" "$KEYS/ark.pub" "$KEYS/root" "$KEYS/root.pub" "$ASKPASS"
# Put back what this test set up in the container: ark's password (locked again, as useradd left it), the account
# backups, and root's key file.
usermod -p '!' ark
cp -a "$KEYS/passwd-" "$KEYS/shadow-" /etc/
rm -f "$KEYS/passwd-" "$KEYS/shadow-"
rm -f /root/.ssh/authorized_keys
printf 'failures=%s\n' "$FAILS"
[ "$FAILS" = 0 ]
