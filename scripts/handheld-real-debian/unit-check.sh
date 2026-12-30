#!/bin/bash
# RK3326 Studio: unit time limits under a real systemd. Runs INSIDE the booted test container, as the last unit
# (rk3326-test-driver.service, see run.sh section 8). Writes PASS/FAIL lines to /rk3326-shimlog/unit-check.txt and then
# powers the container off.
OUT=/rk3326-shimlog/unit-check.txt
UNITS=/etc/systemd/system
: > "$OUT"
check() { # text, command...
  local text="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "PASS  $text" >> "$OUT"; else echo "FAIL  $text" >> "$OUT"; fi
}

# 1. The app's own before unit ran at boot, and succeeded.
check "the app's before unit ran at boot and succeeded" \
  test "$(systemctl show -p Result --value rk3326-studio-before.service)" = success
check "the app's before unit has its time limit (90 s)" \
  test "$(systemctl show -p TimeoutStartUSec --value rk3326-studio-before.service)" = "1min 30s"

# 2. A copy of the before unit whose command sleeps past a 3 s limit. systemd must end it at the limit.
sed -e 's|^ExecStart=.*|ExecStart=/bin/sleep 600|' -e 's|^TimeoutStartSec=.*|TimeoutStartSec=3|' \
  "$UNITS/rk3326-studio-before.service" > "$UNITS/rk3326-test-slow.service"
start=$(date +%s)
systemctl start rk3326-test-slow.service
end=$(date +%s)
elapsed=$((end - start))
result=$(systemctl show -p Result --value rk3326-test-slow.service)
check "a unit that sleeps past its limit is ended by systemd (Result=timeout)" test "$result" = timeout
check "it is ended at its limit, not later (took ${elapsed}s, limit 3s, allowed up to 15s)" test "$elapsed" -le 15

# 3. A menu-like unit, started after the slow one, still starts.
printf '[Unit]\nDescription=menu stand-in\n[Service]\nType=oneshot\nExecStart=/bin/touch /rk3326-shimlog/menu-started\nRemainAfterExit=yes\n' \
  > "$UNITS/rk3326-test-menu.service"
systemctl start rk3326-test-menu.service
check "the menu-like unit still starts after the slow unit timed out" test -e /rk3326-shimlog/menu-started
check "the menu-like unit is active" systemctl is-active -q rk3326-test-menu.service

printf 'failed units: %s\n' "$(systemctl list-units --failed --no-legend | wc -l)" >> "$OUT"
systemctl --no-block poweroff
