#!/bin/bash
# RetroMaxxed: the handheld app in a real Debian system (bookworm, the base dArkOS is built on).
#
# What it does, in its own work folder (default: a new folder under $TMPDIR, or HANDHELD_REAL_WORK):
#   1. builds a minimal Debian bookworm root with systemd, OpenSSH and exFAT tools (mmdebstrap, from the normal mirrors)
#   2. builds the app from this checkout (test/handheld-real-debian-build.test.ts) and runs it inside that root with
#      systemd-nspawn: install, install again, the settings matrix, remove
#   3. compares the whole root before and after (paths, owners, rights, sizes, contents), and checks the start-up units
#      with systemd-analyze verify
# Nothing outside the work folder is changed. The test host's own /etc, /home and services are not touched.
# systemd cannot run as PID 1 in the container, so systemctl is a stand-in (see systemctl-stand-in.sh). Everything else
# is the real thing. What is NOT done here is listed at the end of the report and in the work log.
#
# Usage (as root on Linux): scripts/handheld-real-debian/run.sh
# Needs: mmdebstrap, systemd-nspawn (systemd-container), debian-archive-keyring, node, npx (for the app build).
# Exit status: 0 when every check passed; 1 when a check failed; 2 when a tool is missing.

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
WORK=${HANDHELD_REAL_WORK:-$(mktemp -d "${TMPDIR:-/tmp}/rk3326-real-debian.XXXXXX")}
BASE="$WORK/base"
ROOT="$WORK/root"
INSTALLED="$WORK/installed"
CASE="$WORK/case"
APP="$WORK/app/RetroMaxxed.sh"
SHIM="$HERE/systemctl-stand-in.sh"
SHIMLOG="$WORK/shimlog"
SSHROOT="$WORK/ssh-root"
REPORT="$WORK/report.txt"
KEYRING=/usr/share/keyrings/debian-archive-keyring.gpg
APP_PATH="/roms/tools/RetroMaxxed.sh"
SETTINGS_REL="roms/rk3326-studio/settings.conf"
EXCLUDE_REL="roms/tools/RetroMaxxed.sh"   # the app removes itself on removal, so the file itself is left out of the comparison
FAILS=0
CHECKS=0
NOT_DONE=()

log() { printf '%s\n' "$*" | tee -a "$REPORT"; }
check() { # text, command...
  local text="$1"; shift
  CHECKS=$((CHECKS + 1))
  if "$@" >/dev/null 2>&1; then log "PASS  $text"; else log "FAIL  $text"; FAILS=$((FAILS + 1)); fi
}

# ---- Tools ----
if [ "$(id -u)" != 0 ]; then echo "Run as root: the test root needs root to set owners and run systemd-nspawn." >&2; exit 2; fi
for t in mmdebstrap systemd-nspawn systemd-analyze node npx sha256sum; do
  command -v "$t" >/dev/null 2>&1 || { echo "Missing tool: $t" >&2; exit 2; }
done
[ -f "$KEYRING" ] || { echo "Missing $KEYRING (package debian-archive-keyring)." >&2; exit 2; }
mkdir -p "$WORK/bin" "$SHIMLOG" "$WORK/app"
# GNU tar 1.35 saves absolute symlinks as plain files unless --absolute-names is given, which breaks the Debian root.
# The wrapper only adds that option, for this run's mmdebstrap.
printf '#!/bin/sh\nexec /usr/bin/tar --absolute-names "$@"\n' > "$WORK/bin/tar"
chmod +x "$WORK/bin/tar"
: > "$REPORT"
log "Work folder: $WORK"
log "Started: $(date -u +%Y-%m-%dT%H:%M:%SZ)"

# ---- 1. Debian root ----
if [ ! -f "$WORK/base.done" ]; then
  rm -rf "$BASE"
  PATH="$WORK/bin:$PATH" mmdebstrap --mode=root --variant=minbase --keyring="$KEYRING" \
    --include=systemd-sysv,openssh-server,exfatprogs,util-linux,procps,kmod,dialog,ca-certificates,iproute2,sudo \
    bookworm "$BASE" http://deb.debian.org/debian > "$WORK/mmdebstrap.log" 2>&1 || { log "FAIL  build the Debian root (see $WORK/mmdebstrap.log)"; exit 1; }
  touch "$WORK/base.done"
fi
log "PASS  Debian bookworm root is built ($(cat "$BASE/etc/debian_version" 2>/dev/null))"

# ---- 2. The app, built from this checkout ----
( cd "$REPO" && RK3326_BUILD_APP_TO="$WORK/app/full.sh" npx vitest run test/handheld-real-debian-build.test.ts > "$WORK/app/build.log" 2>&1 ) \
  && log "PASS  the app builds from this checkout" || { log "FAIL  the app builds (see $WORK/app/build.log)"; exit 1; }
# Same app, with its last line (main) replaced by a dispatcher: the screens need buttons, which the container does not have.
# Everything else in the file is the shipped text. The dispatcher only calls install_all or remove_all.
MAIN_LINE=$(grep -n '^main$' "$WORK/app/full.sh" | tail -n 1 | cut -d: -f1)
[ -n "$MAIN_LINE" ] || { log "FAIL  the built app has a main line"; exit 1; }
{
  head -n "$((MAIN_LINE - 1))" "$WORK/app/full.sh"
  cat <<'DISPATCH'
case "${1:-}" in
  install) install_all; exit $? ;;
  remove) remove_all; exit $? ;;
  *) echo "usage: install|remove" >&2; exit 2 ;;
esac
DISPATCH
} > "$APP"
chmod 755 "$APP"

# ---- helpers (run_in, fresh_copy, snapshot) are in lib.sh ----
source "$HERE/lib.sh"

# ---- 3. Test root: setup (accounts, the games folder, RetroArch settings) ----
fresh_copy "$BASE" "$ROOT"
DEFAULT_RA_LINES=""
for k in savestate_auto_save savestate_auto_load autosave_interval rewind_enable run_ahead_enabled video_shader_enable fastforward_ratio; do
  DEFAULT_RA_LINES="$DEFAULT_RA_LINES$k = \"__default__\"\n"
done
run_in "$ROOT" "set -e
useradd -m -u 1000 -s /bin/bash ark
mkdir -p /roms/tools /roms/nes /home/ark/.config/retroarch /home/ark/.config/retroarch32 /home/ark/.emulationstation
printf '$DEFAULT_RA_LINES' > /home/ark/.config/retroarch/retroarch.cfg
printf '$DEFAULT_RA_LINES' > /home/ark/.config/retroarch32/retroarch.cfg
chown -R ark:ark /home/ark
" && log "PASS  test root set up (user ark, roms/nes, RetroArch settings with placeholders)" \
  || { log "FAIL  test root set up"; exit 1; }
cp "$APP" "$ROOT$APP_PATH"
chmod 755 "$ROOT$APP_PATH"

# ---- 4. Install ----
fresh_copy "$ROOT" "$WORK/pre"   # the root before install: every power-cut case starts from it
snapshot "$ROOT" "$WORK/before.meta"
run_in "$ROOT" "bash '$APP_PATH' install"; rc=$?
check "install exits 0" test "$rc" = 0
check "start-up script is in place (/usr/local/bin/rk3326-studio-boot)" test -x "$ROOT/usr/local/bin/rk3326-studio-boot"
check "before unit is in place" test -f "$ROOT/etc/systemd/system/rk3326-studio-before.service"
check "volume unit is in place" test -f "$ROOT/etc/systemd/system/rk3326-studio-volume.service"
check "volume unit is wanted by emulationstation.service" test -L "$ROOT/etc/systemd/system/emulationstation.service.wants/rk3326-studio-volume.service"
check "before unit is wanted by multi-user.target" test -L "$ROOT/etc/systemd/system/multi-user.target.wants/rk3326-studio-before.service"
check "settings file is on the card" test -f "$ROOT/$SETTINGS_REL"
snapshot "$ROOT" "$WORK/after-install.meta"

# Running it again changes nothing.
run_in "$ROOT" "bash '$APP_PATH' install"; rc=$?
snapshot "$ROOT" "$WORK/after-install2.meta"
check "second install exits 0" test "$rc" = 0
check "second install changes nothing" cmp -s "$WORK/after-install.meta" "$WORK/after-install2.meta"

# Unit files: real systemd rules, checked offline.
run_in "$ROOT" "systemd-analyze verify /etc/systemd/system/rk3326-studio-before.service /etc/systemd/system/rk3326-studio-volume.service" > "$WORK/verify.txt" 2>&1
rc=$?
check "systemd-analyze verify accepts both units (exit 0)" test "$rc" = 0
check "systemd-analyze verify prints nothing" test ! -s "$WORK/verify.txt"

fresh_copy "$ROOT" "$INSTALLED"

# ---- 5. Settings matrix: every value of every setting in data/handheld-settings.json ----
MATRIX=$(cd "$REPO" && node -e '
const d = require("./data/handheld-settings.json")
for (const s of d.settings) for (const v of s.values) console.log([s.id, s.file, s.style, s.key, v.value].join("\t"))
')
while IFS=$'\t' read -r id file style key value; do
  fresh_copy "$INSTALLED" "$CASE"
  printf 'format=1\nset.%s=%s\n' "$id" "$value" >> "$CASE/$SETTINGS_REL"
  [ "$id" = rewind_buffer ] && printf 'set.rewind_cores=true\n' >> "$CASE/$SETTINGS_REL"
  run_in "$CASE" "/usr/local/bin/rk3326-studio-boot before"; rc=$?
  if [ "$file" = retroarch ]; then
    check "setting $id=$value: boot before exits 0" test "$rc" = 0
    for cfg in "$CASE/home/ark/.config/retroarch/retroarch.cfg" "$CASE/home/ark/.config/retroarch32/retroarch.cfg"; do
      check "setting $id=$value: $(basename "$(dirname "$cfg")") has $key = \"$value\"" grep -Fxq "$key = \"$value\"" "$cfg"
    done
  else
    # Per-folder settings (rewind_core, rewind_buffer) are written into the core override files under the RetroArch
    # folders. A buffer size is written only together with rewind on, so that case also sets rewind_cores=true.
    check "setting $id=$value: boot before exits 0" test "$rc" = 0
    if [ "$id" = rewind_cores ] && [ "$value" = false ]; then
      check "setting $id=false: no core override turns rewind on" \
        bash -c '! grep -rFq -- "rewind_enable = \"true\"" "$1"' _ "$CASE/home/ark/.config"
    else
      check "setting $id=$value: a file under /home/ark/.config has $key = \"$value\"" \
        grep -rFq -- "$key = \"$value\"" "$CASE/home/ark/.config"
    fi
  fi
done <<< "$MATRIX"
rm -rf "$CASE"

# ---- 5b. An sshd too old to know Include, imitated: the same root with the Include line and sshd_config.d removed ----
# This is an imitation. No old Ubuntu was built here; the note says so.
# Every start here runs with --private-network: the port check must read this container's own ports. Without it, a
# busy port 22 on the test host (a real sshd on the runner) made the app leave SSH off, which is right for a real
# handheld, but not what this check tests.
fresh_copy "$INSTALLED" "$WORK/noinc"
sed -i '/^Include /d' "$WORK/noinc/etc/ssh/sshd_config"
sys_sha_start=$(sha256sum "$WORK/noinc/etc/ssh/sshd_config" | cut -d' ' -f1)
rm -rf "$WORK/noinc/etc/ssh/sshd_config.d"
snapshot "$WORK/noinc" "$WORK/noinc-start.meta"
NKEY="$SHIMLOG/noinc-key"; ssh-keygen -q -t ed25519 -N '' -f "$NKEY" -C noinc
printf 'format=1\nwish=on\nkey=%s\n' "$(cut -d' ' -f1,2 "$NKEY.pub")" > "$WORK/noinc/roms/rk3326-studio/ssh-request.txt"
run_in "$WORK/noinc" "/usr/local/bin/rk3326-studio-boot after" --private-network; rc=$?
run_in "$WORK/noinc" "/usr/local/bin/rk3326-studio-boot after" --private-network; rc2=$?
snapshot "$WORK/noinc" "$WORK/noinc-end.meta"
check "imitated old sshd: the after stage exits 0 twice" test "$rc" = 0 -a "$rc2" = 0
# Since da2787c, without the Include line our own copy of the SSH service runs. The system's sshd_config is not touched.
NSSH="$WORK/noinc/etc/ssh/sshd_config"
NOWN="$WORK/noinc/var/lib/rk3326-studio/sshd"
check "imitated old sshd: the system's sshd_config is byte for byte as before" test "$(sha256sum "$NSSH" | cut -d' ' -f1)" = "$sys_sha_start"
check "imitated old sshd: our own sshd settings have only the key, user ark and password login off" bash -c \
  "grep -qx 'AllowUsers ark' '$NOWN/sshd_config' && grep -qx 'PasswordAuthentication no' '$NOWN/sshd_config' && ! grep -q '^Include' '$NOWN/sshd_config'"
# Our daemon lives only as long as the container session that started it, so the start and the pid check share one session.
run_in "$WORK/noinc" "/usr/local/bin/rk3326-studio-boot after; p=\$(cat /var/lib/rk3326-studio/sshd/sshd.pid 2>/dev/null); [ -n \"\$p\" ] && kill -0 \"\$p\"" --private-network; rc4=$?
check "imitated old sshd: our own sshd is running (its pid is alive, same session as the start)" test "$rc4" = 0
check "imitated old sshd: the SSH note is written once, not at each start" test \
  "$(grep -c "SSH is on for this computer's key" "$WORK/noinc/roms/rk3326-studio/handheld-changes.txt")" = 1
# Turning off, then the next start: our copy stops, the system's sshd_config is still the same file.
printf 'format=1\nwish=off\nkey=%s\n' "$(cut -d' ' -f1,2 "$NKEY.pub")" > "$WORK/noinc/roms/rk3326-studio/ssh-request.txt"
run_in "$WORK/noinc" "/usr/local/bin/rk3326-studio-boot after" --private-network; rc3=$?
check "imitated old sshd: turning off exits 0" test "$rc3" = 0
check "imitated old sshd: turning off removes our settings and key line" bash -c \
  "test ! -e '$NOWN/sshd_config' && ! grep -q 'rk3326' '$WORK/noinc/home/ark/.ssh/authorized_keys' 2>/dev/null"
check "imitated old sshd: the system's sshd_config is still byte for byte as before" bash -c \
  "test \"\$(sha256sum '$NSSH' | cut -d' ' -f1)\" = '$sys_sha_start'"
rm -rf "$WORK/noinc"

# ---- 6. SSH switch: a real sshd and real key logins, in a copy of the installed root ----
# The check runs in a container with its own network (127.0.0.1 only), so the test host's network is not used.
fresh_copy "$INSTALLED" "$SSHROOT"
systemd-nspawn -q -D "$SSHROOT" --register=no --keep-unit --private-network \
  --bind-ro="$SHIM:/usr/local/sbin/systemctl" --bind="$SHIMLOG:/rk3326-shimlog" \
  --bind-ro="$HERE/ssh-check.sh:/rk3326-test/ssh-check.sh" \
  --setenv=LC_ALL=C.UTF-8 -- /bin/bash /rk3326-test/ssh-check.sh > "$WORK/ssh-check.txt" 2> >(grep -v 'Attempted to remove disk file system' >&2)
rc=$?
while IFS= read -r line; do
  case "$line" in
    PASS*) log "PASS  SSH: ${line#PASS  }" ;;
    FAIL*) log "FAIL  SSH: ${line#FAIL  }"; FAILS=$((FAILS + 1)); CHECKS=$((CHECKS + 1)) ;;
  esac
done < "$WORK/ssh-check.txt"
check "SSH check script ran to the end (exit 0)" test "$rc" = 0
SSHPASS=$(grep -c '^PASS' "$WORK/ssh-check.txt" || true)
CHECKS=$((CHECKS + SSHPASS))
# Switching SSH off must leave the root as it was after install (the answer file to the desktop app is the one
# file SSH leaves on the card, and it is named here), and then removing the app must put back the start (before install).
snapshot "$SSHROOT" "$WORK/ssh-after-off.meta"
# The card files the SSH switch and the start-up run write are the only differences allowed (the answer to the desktop
# app, the request, the change notes, the Wi-Fi check and the emulator list written at each start, with its cache).
check "SSH off leaves the root as it was after install, except the card's SSH and start-up notes" \
  bash -c 'diff "$1" "$2" | grep "^[<>]" | grep -Ev "roms/rk3326-studio/(ssh-answer|ssh-request|handheld-changes|wifi-check|state/emulators|state/emulators-cache)\.txt" | grep -q . && exit 1; exit 0' _ \
  "$WORK/after-install.meta" "$WORK/ssh-after-off.meta"
systemd-nspawn -q -D "$SSHROOT" --register=no --keep-unit \
  --bind-ro="$SHIM:/usr/local/sbin/systemctl" --bind="$SHIMLOG:/rk3326-shimlog" \
  --setenv=LC_ALL=C.UTF-8 -- /bin/bash -c "bash '$APP_PATH' remove" 2> >(grep -v 'Attempted to remove disk file system' >&2)
rc=$?
rm -f -- "$SSHROOT$APP_PATH"
check "remove after SSH on and off exits 0" test "$rc" = 0
snapshot "$SSHROOT" "$WORK/ssh-after-remove.meta"
check "remove after SSH on and off puts the root back as before install" diff -u "$WORK/before.meta" "$WORK/ssh-after-remove.meta"
rm -rf "$SSHROOT"

# ---- 6b. Power cuts and unit time limits (run at the same time) ----
# A power cut is a stop (exit 137) right after journal line N, or at a named SSH step. Each cut is followed by the start
# stage, then removal, then a comparison with the root before install. Cases run four at a time, each in its own copy.
# Unit time limits run in a real systemd boot of a copy at the same time (section 8 at the end checks its result).
unit_boot() {
  local root="$WORK/unit-root"
  fresh_copy "$INSTALLED" "$root"
  cat > "$root/etc/systemd/system/rk3326-test-driver.service" <<'UNIT'
[Unit]
Description=RetroMaxxed test driver (test container only)
After=rk3326-studio-before.service
[Service]
Type=oneshot
ExecStart=/bin/bash /rk3326-test/unit-check.sh
TimeoutStartSec=120
[Install]
WantedBy=multi-user.target
UNIT
  ln -sf /etc/systemd/system/rk3326-test-driver.service "$root/etc/systemd/system/multi-user.target.wants/rk3326-test-driver.service"
  timeout 300 systemd-nspawn -q -D "$root" --register=no --keep-unit -b \
    --bind-ro="$LIB_DIR/unit-check.sh:/rk3326-test/unit-check.sh" --bind="$SHIMLOG:/rk3326-shimlog" \
    > "$WORK/unit-boot.log" 2>&1
  rm -rf "$root"
}
: > "$WORK/unit-check.txt"; rm -f "$SHIMLOG/unit-check.txt"
unit_boot &
UNIT_PID=$!

# The cut cases use the test root "/." throughout, so their base is installed that way too (the journal records the
# paths as they were written, and a root installed without the marker would not match).
CUTBASE="$WORK/inst-dot"
fresh_copy "$WORK/pre" "$CUTBASE"
run_in "$CUTBASE" "bash '$APP_PATH' install" --setenv=RK3326_STUDIO_TEST_ROOT=/. >/dev/null; rc=$?
check "install under the test root /. exits 0 (base for the cuts)" test "$rc" = 0

# Clean SSH on, in a copy, to count the journal lines SSH on writes (and to start the SSH-off cases from).
fresh_copy "$CUTBASE" "$WORK/on-root"
KEY_ON="$SHIMLOG/cut-on-key"; ssh-keygen -q -t ed25519 -N '' -f "$KEY_ON" -C on
printf 'format=1\nwish=on\nkey=%s\n' "$(cut -d' ' -f1,2 "$KEY_ON.pub")" > "$WORK/on-root/roms/rk3326-studio/ssh-request.txt"
run_in "$WORK/on-root" "/usr/local/bin/rk3326-studio-boot after" --setenv=RK3326_STUDIO_TEST_ROOT=/. >/dev/null; rc=$?
check "clean SSH on (the base for the SSH-off cuts) exits 0" test "$rc" = 0
M=$(wc -l < "$CUTBASE/var/lib/rk3326-studio/changes.tsv")
L=$(( $(wc -l < "$WORK/on-root/var/lib/rk3326-studio/changes.tsv") - M ))
log "journal lines: install $M, SSH on $L"

export WORK SHIMLOG HERE RESULTS="$WORK/cut/results.txt"
mkdir -p "$WORK/cut"; : > "$WORK/cut/results.txt"
CASES="$WORK/cut/cases.tsv"; : > "$CASES"
for n in $(seq 1 "$M"); do printf 'install\tinstall-%s\t--setenv=RK3326_STUDIO_TEST_CRASH_LINE=%s\t%s\n' "$n" "$n" "$WORK/pre" >> "$CASES"; done
for n in $(seq "$((M + 1))" "$((M + L))"); do printf 'ssh-on\tssh-line-%s\t--setenv=RK3326_STUDIO_TEST_CRASH_LINE=%s\t%s\n' "$n" "$n" "$CUTBASE" >> "$CASES"; done
for step in key-journal key-written conf-journal conf-written test-passed svc-journal started; do
  printf 'ssh-on\tssh-%s\t--setenv=RK3326_SSH_TEST_CRASH=%s\t%s\n' "$step" "$step" "$CUTBASE" >> "$CASES"
done
for step in off-restored off-answer; do
  printf 'ssh-off\tssh-off-%s\t--setenv=RK3326_SSH_TEST_CRASH=%s\t%s\n' "$step" "$step" "$WORK/on-root" >> "$CASES"
done
run_case() { IFS=$'\t' read -r k l c s <<< "$1"; SRC="$s" bash "$HERE/power-cut-case.sh" "$k" "$l" "$c"; }
export -f run_case
xargs -P 4 -d '\n' -I{} bash -c 'run_case "$1"' _ {} < "$CASES"
rm -rf "$WORK/on-root"

NCASES=$(wc -l < "$CASES")
NGOOD=$(awk -F'\t' '$2 == "cut=137" && $3 == "boot=0" && $4 == "remove=0" && $5 == "diff=0"' "$WORK/cut/results.txt" | wc -l)
while IFS=$'\t' read -r label cutv bootv remv diffv; do
  if [ "$cutv" = cut=137 ] && [ "$bootv" = boot=0 ] && [ "$remv" = remove=0 ] && [ "$diffv" = diff=0 ]; then
    log "PASS  power cut $label: the start stage and removal give back the whole root"
  else
    log "FAIL  power cut $label: $cutv $bootv $remv $diffv"; FAILS=$((FAILS + 1)); CHECKS=$((CHECKS + 1))
  fi
done < <(sort -V "$WORK/cut/results.txt")
[ "$(wc -l < "$WORK/cut/results.txt")" = "$NCASES" ] || { log "FAIL  power cuts: $NCASES cases were planned, $(wc -l < "$WORK/cut/results.txt") ran"; FAILS=$((FAILS + 1)); }

wait "$UNIT_PID"
# ---- 8. Unit time limits, real systemd (section 6b runs it) ----
if [ -f "$SHIMLOG/unit-check.txt" ]; then
  while IFS= read -r line; do
    case "$line" in PASS*) log "PASS  units: ${line#PASS  }" ;; FAIL*) log "FAIL  units: ${line#FAIL  }"; FAILS=$((FAILS + 1)) ;; esac
  done < "$SHIMLOG/unit-check.txt"
  rm -f "$SHIMLOG/unit-check.txt"
else
  log "FAIL  units: the real-systemd boot wrote no result (see $WORK/unit-boot.log)"; FAILS=$((FAILS + 1))
fi

# ---- 6c. A power cut between every two stages, with every feature on (stage-cut-case.sh, one case per stop marker) ----
# Each stop marker sits right after one step of the start stages (boot.sh: stage_stop). Each case then does two full
# starts and removal. The root after removal must be the root before install, and every start must exit 0.
STAGE_RES="$WORK/stage-results.txt"
: > "$STAGE_RES"
STOPS=$(grep -o 'stage_stop [a-z:-]*' "$REPO/handheld/payload/boot.sh" | awk '{print $2}')
for m in $STOPS; do
  WORK="$WORK" SHIMLOG="$SHIMLOG" CUTBASE="$CUTBASE" RESULTS="$STAGE_RES" bash "$HERE/stage-cut-case.sh" "$m" >> "$WORK/stage-cases.log" 2>&1
done
stops_total=$(printf '%s\n' "$STOPS" | grep -c .)
check "stage cuts: every marker was run ($stops_total cases)" test "$(wc -l < "$STAGE_RES")" = "$stops_total"
check "stage cuts: every cut stopped the run (exit 99)" bash -c "! grep -qv 'cut=99' '$STAGE_RES'"
check "stage cuts: every start after the cut exits 0, and so does removal" bash -c \
  "! grep -Eqv 'start=0/0/0/0.*remove=0' '$STAGE_RES'"
check "stage cuts: removal after every cut gives back the root before install" bash -c \
  "! grep -Eqv 'diff=0[[:space:]]' '$STAGE_RES'"

# ---- 7. Remove ----
run_in "$ROOT" "bash '$APP_PATH' remove"; rc=$?
rm -f -- "$ROOT$APP_PATH"
check "remove exits 0" test "$rc" = 0
check "remove leaves no start-up script" test ! -e "$ROOT/usr/local/bin/rk3326-studio-boot"
check "remove leaves no unit files" test ! -e "$ROOT/etc/systemd/system/rk3326-studio-before.service"
check "remove leaves no wants links" test -z "$(find "$ROOT/etc/systemd/system" -name 'rk3326-studio-*' 2>/dev/null)"
snapshot "$ROOT" "$WORK/after-remove.meta"
# The app's own file was excluded from every snapshot, so the rest of the root must now match the start, line for line.
check "remove puts the whole root back (same paths, owners, rights, sizes and contents as before install)" \
  diff -u "$WORK/before.meta" "$WORK/after-remove.meta"

# ---- 8. Read-only games card (its own image; skipped with a reason where exFAT cannot be mounted) ----
RO_OUT="$WORK/readonly-case.txt"
bash "$HERE/readonly-case.sh" "$ROOT" "$WORK/app/full.sh" "$APP" "$WORK/readonly" > "$RO_OUT" 2>&1; ro_rc=$?
while IFS= read -r line; do
  case "$line" in
    PASS*) log "PASS  read-only card: ${line#PASS  }" ;;
    FAIL*) log "FAIL  read-only card: ${line#FAIL  }"; FAILS=$((FAILS + 1)) ;;
    SKIP*) log "SKIP  read-only card: ${line#SKIP  }" ;;
    NOTE*) log "NOTE  read-only card: ${line#NOTE  }" ;;
  esac
done < "$RO_OUT"
[ "$ro_rc" = 0 ] || { log "FAIL  read-only card: the case script exited $ro_rc"; FAILS=$((FAILS + 1)); }

# ---- 7. Not done here ----
NOT_DONE+=("Ubuntu 19.10-like root: not built; the old sshd is an imitation (the same root without Include)")
NOT_DONE+=("Screens with buttons (dialog + gptokeyb): the container has no buttons; install_all and remove_all were called directly")

log ""
CHECKS=$(grep -c '^\(PASS\|FAIL\)' "$REPORT")
FAILS=$(grep -c '^FAIL' "$REPORT")
log "Checks: $CHECKS   failed: $FAILS"
for n in "${NOT_DONE[@]}"; do log "NOT DONE  $n"; done
log "Finished: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
log "Report: $REPORT"
[ "$FAILS" = 0 ]
