#!/bin/bash
# RK3326 Studio Helper
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Run once from the Tools menu (this file lives in the tools folder of the games card, /roms/tools or /roms2/tools).
# It explains what it does, then installs or updates the start-up helper, or removes it when the card's settings
# say remove=1. Everything it changes is written down first, so removal puts every file back the way it was.
# Safe to run twice. If it stops half-way, the handheld still starts normally.

FS="${RK3326_STUDIO_TEST_ROOT:-}"
HELPER_VERSION="@@HELPER_VERSION@@"
SELF="$0"
TOOLS_DIR=$(cd "$(dirname "$SELF")" 2>/dev/null && pwd)
# The Tools menu runs this from /opt/system/Tools, which is /roms/tools or /roms2/tools bind-mounted there. So the
# games folder is found by comparing folders (same directory, whatever the path): /roms2 first, then /roms.
# If neither matches, the folder above the tools folder is used.
ROOT_ABS=""
for candidate in "$FS/roms2" "$FS/roms"; do
  if [ -d "$candidate/tools" ] && [ "$candidate/tools" -ef "$TOOLS_DIR" ]; then
    ROOT_ABS="$candidate"
    break
  fi
done
[ -n "$ROOT_ABS" ] || ROOT_ABS=$(dirname "$TOOLS_DIR")
ROMS_ROOT="${ROOT_ABS#"$FS"}"
CARD="$ROOT_ABS/rk3326-studio"
SETTINGS="$CARD/settings.conf"
STATE="$CARD/state"
# The undo list and the originals of system files are root-only, not on the card.
VARLIB="$FS/var/lib/rk3326-studio"
MANIFEST="$VARLIB/changes.tsv"
BOOT_BIN="$FS/usr/local/bin/rk3326-studio-boot"
UNIT_DIR="$FS/etc/systemd/system"
ARK_HOME="$FS/home/ark"
HOOK_START="$ARK_HOME/.emulationstation/scripts/game-start/rk3326-studio.sh"
HOOK_END="$ARK_HOME/.emulationstation/scripts/game-end/rk3326-studio.sh"
LEADERBOARD_NAME="RK3326 Studio Leaderboard.sh"
CLEANUP_NAME="RK3326 Studio Clean Up Last Played.sh"

say() { printf '%s\n' "$@"; }

# Shows the text on the handheld's screen when dialog is there, and always prints it.
explain() {
  say "$@"
  if [ -z "$FS" ] && command -v dialog >/dev/null 2>&1 && [ -c /dev/tty1 ]; then
    dialog --timeout 15 --backtitle "RK3326 Studio" --title "RK3326 Studio Helper" \
      --msgbox "$(printf '%s\n' "$@")" 18 66 </dev/tty1 >/dev/tty1 2>&1 || true
  fi
}

# Runs a command as root on the handheld. Tests run in the fake root, which needs no sudo.
as_root() {
  if [ -n "$FS" ] || [ "$(id -u)" = 0 ]; then
    "$@"
  else
    sudo -n "$@"
  fi
}

# Writes one journal line before the change it describes. Fields are tab separated.
journal() {
  as_root mkdir -p "$VARLIB" && as_root chmod 700 "$VARLIB" || return 1
  printf '%s\n' "$(IFS=$'\t'; printf '%s' "$*")" | as_root tee -a "$MANIFEST" >/dev/null
}

# Writes a file of ours from text. Only replaces a file that already carries our name, and never one that is not ours.
put_file() { # text dest mode root(yes|no)
  local text="$1" dest="$2" mode="$3" use_root="$4" dir tmp
  if [ -e "$dest" ] && ! grep -q 'RK3326 Studio' "$dest" 2>/dev/null; then
    say "Not changing $dest: it is not ours."
    return 1
  fi
  mkdir -p "$CARD" || return 1
  tmp="$CARD/helper-tmp-$$-${dest##*/}"
  printf '%s\n' "$text" | sed "s|@@ROMS_ROOT@@|$ROMS_ROOT|g" > "$tmp" || { rm -f "$tmp"; return 1; }
  if [ -f "$dest" ] && cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    return 0
  fi
  if [ ! -e "$dest" ]; then
    dir=$(dirname "$dest")
    local -a missing=()
    while [ ! -d "$dir" ] && [ "$dir" != / ]; do
      missing=("$dir" "${missing[@]}")
      dir=$(dirname "$dir")
    done
    for dir in "${missing[@]}"; do
      journal mkdir system "$dir" || { rm -f "$tmp"; return 1; }
    done
    if [ "${#missing[@]}" -gt 0 ]; then
      if [ "$use_root" = yes ]; then as_root mkdir -p "${missing[-1]}"; else mkdir -p "${missing[-1]}"; fi
    fi
    journal added system "$dest" || { rm -f "$tmp"; return 1; }
  fi
  if [ "$use_root" = yes ]; then
    as_root install -m "$mode" "$tmp" "$dest" || { rm -f "$tmp"; return 1; }
  else
    install -m "$mode" "$tmp" "$dest" || { rm -f "$tmp"; return 1; }
  fi
  rm -f "$tmp"
  return 0
}

# The start-up scripts and units. Their text is built into this file when the app makes it.
unit_before() {
  cat <<'RK3326_STUDIO_UNIT'
# RK3326 Studio: start-up units
[Unit]
Description=RK3326 Studio: backgrounds and screensaver, before EmulationStation
Before=emulationstation.service
After=local-fs.target
RequiresMountsFor=@@ROMS_ROOT@@

[Service]
Type=oneshot
ExecStart=/usr/local/bin/rk3326-studio-boot before
TimeoutStartSec=45

[Install]
WantedBy=multi-user.target
RK3326_STUDIO_UNIT
}

unit_volume() {
  cat <<'RK3326_STUDIO_UNIT'
# RK3326 Studio: start-up units
[Unit]
Description=RK3326 Studio: start-up volume, after EmulationStation
After=emulationstation.service
RequiresMountsFor=@@ROMS_ROOT@@

[Service]
Type=oneshot
ExecStart=/usr/local/bin/rk3326-studio-boot after
TimeoutStartSec=20

[Install]
WantedBy=emulationstation.service
RK3326_STUDIO_UNIT
}

default_settings() {
  cat <<'RK3326_STUDIO_SETTINGS'
# RK3326 Studio settings. Read at every start. Plain key=value lines; nothing here is run.
format=1
volume=
backgrounds=off
screensaver=0
recordGames=0
RK3326_STUDIO_SETTINGS
}

install_all() {
  explain "RK3326 Studio: installing the start-up helper." \
    "It runs at every start: sets the start-up volume and background pictures," \
    "and records games that drop back to the menu if you turn that on." \
    "Everything it changes is written down so it can be removed again."
  mkdir -p "$CARD" "$STATE" || { say "The card could not be written."; return 1; }
  [ -f "$SETTINGS" ] || { default_settings > "$SETTINGS.tmp" && mv -f "$SETTINGS.tmp" "$SETTINGS"; }
  local failed=0
  put_file "$PAYLOAD_BOOT" "$BOOT_BIN" 755 yes || failed=1
  put_file "$(unit_before)" "$UNIT_DIR/rk3326-studio-before.service" 644 yes || failed=1
  put_file "$(unit_volume)" "$UNIT_DIR/rk3326-studio-volume.service" 644 yes || failed=1
  put_file "$PAYLOAD_GAME_START" "$HOOK_START" 755 no || failed=1
  put_file "$PAYLOAD_GAME_END" "$HOOK_END" 755 no || failed=1
  put_file "$PAYLOAD_TOOL_LEADERBOARD" "$TOOLS_DIR/$LEADERBOARD_NAME" 755 no || failed=1
  put_file "$PAYLOAD_TOOL_CLEANUP" "$TOOLS_DIR/$CLEANUP_NAME" 755 no || failed=1
  as_root systemctl daemon-reload >/dev/null 2>&1
  as_root systemctl enable rk3326-studio-before.service rk3326-studio-volume.service >/dev/null 2>&1 || failed=1
  write_status
  if [ "$failed" = 0 ]; then
    say "RK3326 Studio helper ready. Your settings apply from the next start."
    return 0
  fi
  say "RK3326 Studio helper partly installed. Run this again to finish."
  return 1
}

write_status() {
  local tmp="$CARD/helper.json.tmp"
  printf '{\n  "format": 1,\n  "version": "%s",\n  "installed": true\n}\n' "$HELPER_VERSION" > "$tmp" && mv -f -- "$tmp" "$CARD/helper.json"
}

remove_all() {
  explain "RK3326 Studio: removing the start-up helper." \
    "Every file it changed is put back the way it was."
  local payload failed=0
  as_root systemctl disable rk3326-studio-before.service rk3326-studio-volume.service >/dev/null 2>&1
  payload=$(mktemp "${TMPDIR:-/tmp}/rk3326-undo.XXXXXX") || { say "Could not make a temporary file."; return 1; }
  printf '%s\n' "$PAYLOAD_BOOT" | sed "s|@@ROMS_ROOT@@|$ROMS_ROOT|g" > "$payload"
  as_root bash "$payload" undo
  rm -f -- "$payload"
  if as_root sh -c '[ -s "$1" ]' sh "$MANIFEST"; then
    say "Some changes could not be put back. Nothing else was removed. Run the helper again."
    return 1
  fi
  as_root rm -f "$BOOT_BIN" "$UNIT_DIR/rk3326-studio-before.service" "$UNIT_DIR/rk3326-studio-volume.service" 2>/dev/null
  rm -f -- "$TOOLS_DIR/$LEADERBOARD_NAME" "$TOOLS_DIR/$CLEANUP_NAME" 2>/dev/null
  as_root systemctl daemon-reload >/dev/null 2>&1
  rm -f -- "$CARD/settings.conf" "$CARD/helper.json" "$CARD/themes.conf" "$CARD/games.jsonl" \
    "$CARD/worked.txt" 2>/dev/null
  rm -rf -- "$STATE" 2>/dev/null
  as_root rm -rf -- "$VARLIB" 2>/dev/null
  rm -f -- "$FS/dev/shm/rk3326-studio/current" 2>/dev/null
  rmdir -- "$CARD/backgrounds" 2>/dev/null
  rmdir -- "$CARD" 2>/dev/null
  say "RK3326 Studio helper removed."
  rm -f -- "$SELF"
  return "$failed"
}

main() {
  case "$ROMS_ROOT" in
    /roms|/roms2) ;;
    *) say "RK3326 Studio: this helper must be run from the tools folder of the games card."; return 1 ;;
  esac
  if [ ! -d "$ROOT_ABS/tools" ] && [ "$(basename "$TOOLS_DIR")" != tools ]; then
    say "RK3326 Studio: this helper must be in the tools folder."
    return 1
  fi
  if [ -f "$SETTINGS" ] && [ ! -L "$SETTINGS" ] && grep -qx 'remove=1' "$SETTINGS"; then
    remove_all
  else
    install_all
  fi
}

#@@PAYLOADS@@

main
exit $?
