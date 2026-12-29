#!/bin/bash
# RK3326 Studio: the handheld app in a real Debian system (bookworm, the base dArkOS is built on).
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
APP="$WORK/app/RK3326 Studio.sh"
SHIM="$HERE/systemctl-stand-in.sh"
SHIMLOG="$WORK/shimlog"
SSHROOT="$WORK/ssh-root"
REPORT="$WORK/report.txt"
KEYRING=/usr/share/keyrings/debian-archive-keyring.gpg
APP_PATH="/roms/tools/RK3326 Studio.sh"
SETTINGS_REL="roms/rk3326-studio/settings.conf"
EXCLUDE_REL="roms/tools/RK3326 Studio.sh"   # the app removes itself on removal, so the file itself is left out of the comparison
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

# ---- helpers ----
run_in() { # root command
  # systemd-nspawn always prints one line about its own cleanup; it is not from the command, so it is dropped.
  systemd-nspawn -q -D "$1" --register=no --keep-unit \
    --bind-ro="$SHIM:/usr/local/sbin/systemctl" --bind="$SHIMLOG:/rk3326-shimlog" \
    --setenv=LC_ALL=C.UTF-8 -- /bin/bash -c "$2" 2> >(grep -v 'Attempted to remove disk file system' >&2)
}

fresh_copy() { # from to
  rm -rf "$2"
  cp -a "$1" "$2"
}

# Writes one line per entry: path, type, numeric owner:group, mode, size (files only), link target; then one sha256
# line per regular file. Compared line by line, so any change in paths, owners, rights or contents shows.
snapshot() { # root out
  local r="$1" out="$2" prune
  # ./rk3326-test is the folder systemd-nspawn makes to hold the SSH check script; it is not part of the system.
  prune=( \( -path ./proc -o -path ./sys -o -path ./dev -o -path ./run -o -path ./tmp -o -path ./var/cache \
    -o -path ./var/lib/apt/lists -o -path ./var/log -o -path ./rk3326-test -o -path "./$EXCLUDE_REL" \) -prune -o )
  ( cd "$r" && find . "${prune[@]}" -printf '%p\t%y\t%U:%G\t%m\t%s\t%l\n' | LC_ALL=C sort ) \
    | awk -F'\t' 'BEGIN { OFS = "\t" } $2 == "d" { $5 = "-" } { print }' > "$out"
  ( cd "$r" && find . "${prune[@]}" -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum ) >> "$out"
}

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
# app, the request, the change notes, and the Wi-Fi check written at each start).
check "SSH off leaves the root as it was after install, except the card's SSH and start-up notes" \
  bash -c 'diff "$1" "$2" | grep "^[<>]" | grep -Ev "roms/rk3326-studio/(ssh-answer|ssh-request|handheld-changes|wifi-check)\.txt" | grep -q . && exit 1; exit 0' _ \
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

# ---- 7. Not done here ----
NOT_DONE+=("Ubuntu 19.10-like root and an sshd without Include: not built")
NOT_DONE+=("Power cut at each journal step: not simulated (only the SSH stage has a test crash point)")
NOT_DONE+=("Start-unit time limits under a real systemd: systemd-analyze verify only; no unit was run")
NOT_DONE+=("Screens with buttons (dialog + gptokeyb): the container has no buttons; install_all and remove_all were called directly")

log ""
CHECKS=$(grep -c '^\(PASS\|FAIL\)' "$REPORT")
FAILS=$(grep -c '^FAIL' "$REPORT")
log "Checks: $CHECKS   failed: $FAILS"
for n in "${NOT_DONE[@]}"; do log "NOT DONE  $n"; done
log "Finished: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
log "Report: $REPORT"
[ "$FAILS" = 0 ]
