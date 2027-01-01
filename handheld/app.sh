#!/bin/bash
# RetroMaxxed
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# The handheld app. One entry in the Tools menu (tools/RetroMaxxed.sh on the games card, /roms/tools or /roms2/tools).
# The first time, it explains itself, asks yes or no, and installs the start-up parts. After that it opens its menu:
# Leaderboard, Badges, What next?, Clean up Last Played, Status, and Update (only when this copy is newer than the
# installed parts), and Remove (with a question, default No). Settings are changed in the desktop app; here they are
# only shown. Everything works with a d-pad and two buttons: B or Escape always goes back.
# Everything it changes is written down first, so removal puts every file back the way it was.
# Safe to run twice. If it stops half-way, the handheld still starts normally.

# awk always counts in bytes here. Some systems have gawk, which counts in letters and refuses byte ranges otherwise.
awk() { LC_ALL=C command awk "$@"; }

FS="${RK3326_STUDIO_TEST_ROOT:-}"
APP_NAME="RetroMaxxed"
APP_VERSION="@@HELPER_VERSION@@"
HELPER_VERSION="@@HELPER_VERSION@@"
MARKER="RetroMaxxed"
# The name the app had before 1.0.0 (RK3326 Studio). Files written by 0.1.0 carry it, so both count as ours.
LEGACY_MARKER="RK3326 Studio"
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
# The folder that holds Tools, settings and records ("roms" or "roms2"). The other games folder is looked for at each
# run (see other_games_root), never stored, so a card can be added or taken out in the menu.
HOME_NAME="${ROMS_ROOT#/}"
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
# The handheld's own answer to "How much should the app do for you?", used when settings.conf has none (see read_help_answer).
HELP_FILE="$CARD/help-level.txt"
# Names this app used before it became one file. Removed only when they carry our marker.
OLD_TOOL_NAMES=("RK3326 Studio Helper.sh" "RK3326 Studio Leaderboard.sh" "RK3326 Studio Clean Up Last Played.sh" "RK3326 Studio.sh")
# The screen and the buttons. dialog reads the d-pad and buttons through gptokeyb; nothing here asks for typing.
TTY1="$FS/dev/tty1"
UINPUT="$FS/dev/uinput"
INTTOOLS="$FS/opt/inttools"
GPTK_BIN="$INTTOOLS/gptokeyb"
KEYS_FILE="$FS/dev/shm/rk3326-studio-keys.gptk"
# Written by "Let the computer see this screen" (issue #358): an end time. Removed with the app and at a restart (/dev/shm).
SCREEN_ALLOW_FILE="$FS/dev/shm/rk3326-studio-screen-allow"
UI_IN="$TTY1"
[ -e "$UI_IN" ] || UI_IN=/dev/null
UI_OUT="$TTY1"
[ -e "$UI_OUT" ] || UI_OUT=/dev/null
UI_STARTED=0
UI_H=17
UI_W=45
GPTK_PID=""
ORIG_FONT=""
FONT_SET=0

# ---- Games folders. Tools, settings and records stay on the home folder. The other one (roms2 or roms) is read only
# when it is really there: a plain folder (not a link), mounted where mountpoint can tell, and holding a console.
# With the card out, its mount folder is empty, which reads as "no games card": nothing is read from it or written to it.

# A folder holds a console when it has a plain sub-folder that is not a Tools, theme, BIOS or settings folder.
has_console_folder() {
  local d
  for d in "$1"/*/; do
    [ -d "$d" ] && [ ! -L "${d%/}" ] || continue
    case "${d%/}" in
      */tools|*/themes|*/bios|*/rk3326-studio) continue ;;
    esac
    return 0
  done
  return 1
}

# Whether a folder is a mount point. Checked with mountpoint where it is there; a test root can name a stand-in with
# RK3326_STUDIO_TEST_MOUNTPOINT, honoured only when FS is set. No answer within 2 seconds means not mounted.
mount_check() { # folder
  local p="$1" cmd="mountpoint"
  if [ -n "$FS" ]; then
    cmd="${RK3326_STUDIO_TEST_MOUNTPOINT:-}"
    [ -n "$cmd" ] || return 0
  fi
  command -v "$cmd" >/dev/null 2>&1 || return 0
  if command -v timeout >/dev/null 2>&1; then timeout 2 "$cmd" -q "$p"; else "$cmd" -q "$p"; fi
}

games_card_ok() { # folder
  local p="$1"
  [ -d "$p" ] && [ ! -L "$p" ] || return 1
  mount_check "$p" || return 1
  has_console_folder "$p"
}

# Prints "roms" or "roms2" for the other games folder when it is there. Returns 1 otherwise, or when it is the home folder.
other_games_root() {
  local name p
  for name in roms roms2; do
    [ "$name" = "$HOME_NAME" ] && continue
    p="$FS/$name"
    if [ -e "$p" ] && [ "$p" -ef "$FS$ROMS_ROOT" ]; then continue; fi
    if games_card_ok "$p"; then printf '%s' "$name"; return 0; fi
  done
  return 1
}

# The folders that hold games right now: the home one, then the other one when it is there. One per line.
games_folders() {
  printf '%s\n' "$FS$ROMS_ROOT"
  local other
  other=$(other_games_root) && printf '%s\n' "$FS/$other"
  return 0
}

# ---- The menu. Each screen file adds one line: screen_entry "Name" function ----

MENU_NAMES=()
MENU_FUNCS=()
screen_entry() { MENU_NAMES+=("$1"); MENU_FUNCS+=("$2"); }

#@@SCREENS@@

# ---- Buttons and screen, as the dArkOS tools set them up. Nothing here asks for typing. ----

have_dialog() { command -v dialog >/dev/null 2>&1; }

# Starts gptokeyb (buttons as keys) and sets the screen the way dArkOS's own tools do. Only when dialog is used.
# Returns 1 when the buttons cannot be read (gptokeyb missing); the caller then leaves without opening a dialog.
start_ui() {
  have_dialog || return 1
  [ "$UI_STARTED" = 1 ] && return 0
  UI_STARTED=1
  trap 'stop_ui; exit 130' INT
  trap 'stop_ui; exit 143' TERM
  trap 'stop_ui' EXIT
  as_root chmod 666 "$TTY1" 2>/dev/null
  [ -e "$UINPUT" ] && as_root chmod 666 "$UINPUT" 2>/dev/null
  export SDL_GAMECONTROLLERCONFIG_FILE="$INTTOOLS/gamecontrollerdb.txt"
  export TERM=linux
  [ -e "$INTTOOLS/noshadows.dialogrc" ] && export DIALOGRC="$INTTOOLS/noshadows.dialogrc"
  if grep -qs 190000004b4800000010000001010000 "$FS/etc/emulationstation/es_input.cfg" ||
     [ -e "$FS/dev/input/by-path/platform-gameforce-gamepad-event-joystick" ]; then
    export HOTKEY=l3
  elif [ "$(tr -d '\0' < "$FS/home/ark/.config/.DEVICE" 2>/dev/null)" = MINILOONG ]; then
    export HOTKEY=guide
  fi
  # Only our own gptokeyb is started, and only our own process is stopped later.
  if [ ! -x "$GPTK_BIN" ]; then
    return 1
  fi
  # Only this binary counts: another program's gptokeyb is left alone, and not stopped.
  if ! pgrep -f "$GPTK_BIN" >/dev/null 2>&1; then
    write_key_file
    "$GPTK_BIN" -1 "RetroMaxxed" -c "$KEYS_FILE" >/dev/null 2>&1 &
    GPTK_PID=$!
    sleep 0.2
  fi
  if [ ! -e "$FS/dev/input/by-path/platform-odroidgo2-joypad-event-joystick" ]; then
    ORIG_FONT=$(setfont -v 2>&1 | grep -o '/.*\.psf.*' | head -n 1)
    as_root setfont "$FS/usr/share/consolefonts/Lat7-Terminus20x10.psf.gz" >/dev/null 2>&1 && FONT_SET=1
  fi
  # Boxes fit the screen as measured; with no measure, the smallest size we support.
  local rows cols
  read -r rows cols < <(stty size < "$TTY1" 2>/dev/null)
  case "$rows" in ''|*[!0-9]*) rows=17 ;; esac
  case "$cols" in ''|*[!0-9]*) cols=45 ;; esac
  UI_H=$(( rows - 2 )); [ "$UI_H" -gt 16 ] && UI_H=16
  UI_W=$(( cols - 4 )); [ "$UI_W" -gt 60 ] && UI_W=60
  printf '\033c' > "$TTY1" 2>/dev/null
  printf '\033[?25l' > "$TTY1" 2>/dev/null
  return 0
}

# Puts the buttons, the screen and the cursor back, and stops only our gptokeyb. Safe to call twice.
stop_ui() {
  [ "$UI_STARTED" = 1 ] || return 0
  UI_STARTED=0
  trap - EXIT INT TERM
  if [ -n "$GPTK_PID" ]; then
    kill "$GPTK_PID" 2>/dev/null
    wait "$GPTK_PID" 2>/dev/null
    GPTK_PID=""
  fi
  rm -f -- "$KEYS_FILE"
  if [ "$FONT_SET" = 1 ]; then
    if [ -n "$ORIG_FONT" ]; then as_root setfont "$ORIG_FONT" >/dev/null 2>&1
    else as_root setfont "$FS/usr/share/consolefonts/Lat7-Terminus20x10.psf.gz" >/dev/null 2>&1; fi
    FONT_SET=0
  fi
  export DIALOGRC=
  unset SDL_GAMECONTROLLERCONFIG_FILE HOTKEY
  printf '\033c' > "$TTY1" 2>/dev/null
  printf '\033[?25h' > "$TTY1" 2>/dev/null
}

# Our own key map, as keys.gptk writes it. Back (Select) and B are Escape: B always goes back.
write_key_file() {
  mkdir -p "$FS/dev/shm" 2>/dev/null
  cat > "$KEYS_FILE" <<'KEYS'
back = esc
start = enter
a = enter
b = esc
x = \"
y = \"
l1 = pageup
l2 = \"
l3 = \"
r1 = pagedown
r2 = \"
r3 = \"
up = up
up = repeat
down = down
down = repeat
left = left
left = repeat
right = right
right = repeat
left_analog_up = up
left_analog_down = down
left_analog_left = left
left_analog_right = right
right_analog_up = \"
right_analog_down = \"
right_analog_left = \"
right_analog_right = \"
KEYS
}

# A dialog that exits with anything but OK, Cancel, Escape or the extra button cannot be answered: leave now.
ui_check() {
  case "$1" in
    0|1|3|255) return 0 ;;
  esac
  say "The screen could not be shown, so RetroMaxxed stops here. Nothing more was changed."
  exit 1
}

# The buttons can't be read: say so for a moment, then leave. No question is asked.
cannot_read_buttons() {
  dialog --timeout 8 --backtitle "$APP_NAME" --title "$APP_NAME" \
    --msgbox "The buttons can't be read on this screen, so RetroMaxxed can't be used here. Nothing was changed." 10 40 \
    <"$UI_IN" >"$UI_OUT" 2>&1
  return 0
}

# A message with an OK button. Text is printed as well when dialog is missing.
ui_msg() {
  local text="$1" rc
  if have_dialog; then
    dialog --backtitle "$APP_NAME" --title "$APP_NAME" --msgbox "$text" "$UI_H" "$UI_W" <"$UI_IN" >"$UI_OUT" 2>&1
    rc=$?
    ui_check "$rc"
  else
    printf '%s\n' "$text"
  fi
  return 0
}

# Yes or no. Returns 0 for yes. "no" as the second argument makes No the default. Without dialog the answer is no.
ui_yesno() {
  local text="$1" default="${2:-}" args=() rc
  [ "$default" = no ] && args+=(--defaultno)
  if have_dialog; then
    dialog --backtitle "$APP_NAME" --title "$APP_NAME" "${args[@]}" --yesno "$text" "$UI_H" "$UI_W" <"$UI_IN" >"$UI_OUT" 2>&1
    rc=$?
    ui_check "$rc"
    [ "$rc" = 0 ]
    return $?
  fi
  printf '%s\n' "$text"
  return 1
}

# Shows a text file, scrolled with the d-pad. Printed when dialog is missing.
ui_textbox() { # title file
  local rc
  if have_dialog; then
    dialog --backtitle "$APP_NAME" --title "$1" --textbox "$2" "$UI_H" "$UI_W" <"$UI_IN" >"$UI_OUT" 2>&1
    rc=$?
    ui_check "$rc"
  else
    cat -- "$2"
  fi
  return 0
}

# A list of choices. Prints the chosen name and returns 0; B, Escape or no dialog returns 1; 2 means the screen failed.
# "Let me decide" marks the likely entry: the caller sets MENU_DEFAULT to its name (only from a safe source, such as the
# answer already saved). MENU_REASON is one short line under the question (40 to 45 characters, fits 480x320). With no
# safe source the first entry is selected and there is no reason line.
ui_menu() { # text name...
  local text="$1" choice rc i height default_item=""
  shift
  local -a names=("$@") pairs=()
  have_dialog || return 1
  for i in "${!names[@]}"; do pairs+=("$((i + 1))" "${names[$i]}"); done
  for i in "${!names[@]}"; do [ -n "${MENU_DEFAULT:-}" ] && [ "${names[$i]}" = "$MENU_DEFAULT" ] && default_item="$((i + 1))"; done
  if [ -n "${MENU_REASON:-}" ]; then text="$text"$'\n'"$MENU_REASON"; fi
  height=${#names[@]}; [ "$height" -gt $(( UI_H - 6 )) ] && height=$(( UI_H - 6 ))
  local -a dflt=()
  [ -n "$default_item" ] && dflt=(--default-item "$default_item")
  choice=$(dialog --backtitle "$APP_NAME" --title "$APP_NAME" "${dflt[@]}" --menu "$text" "$UI_H" "$UI_W" "$height" "${pairs[@]}" 2>&1 1>"$UI_OUT" <"$UI_IN")
  rc=$?
  case "$rc" in
    0) ;;
    1|255) return 1 ;;
    *) return 2 ;;
  esac
  case "$choice" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "$choice" -ge 1 ] && [ "$choice" -le "${#names[@]}" ] || return 1
  printf '%s' "${names[$((choice - 1))]}"
}

# ---- Small helpers ----

say() { printf '%s\n' "$@"; SAID="${SAID:+$SAID }$*"; }

# Keeps a note of a failed step where it survives a power-off. On a card that refuses writes, the note goes to the Linux
# side (/var/lib/rk3326-studio, when sudo works), then to the home folder. When the card takes writes again, the note is
# copied there (see note_copy_to_card). Logs in /dev/shm are gone at the next start, so they are not used.
note_failure() { # what
  local what=$1 when ro line place
  when=$(date '+%Y-%m-%d %H:%M' 2>/dev/null)
  ro=$(awk -v m="$ROMS_ROOT" '$2 == m { print $4 }' "$FS/proc/mounts" 2>/dev/null | head -n 1)
  line=$(printf '%s  %s did not finish: %s' "$when" "$what" "${SAID:-no reason given}")
  [ -n "$ro" ] && line="$line
  games card mount options: $ro"
  if [ -n "$CARD_WRITE_REASON" ]; then
    as_root mkdir -p "$VARLIB" 2>/dev/null && printf '%s\n' "$line" | as_root tee -a "$VARLIB/install-problem.txt" >/dev/null 2>&1 && { printf '%s' "$VARLIB/install-problem.txt"; return 0; }
  fi
  for place in "$CARD/install-problem.txt" "$ARK_HOME/rk3326-studio-install-problem.txt"; do
    { printf '%s\n' "$line"; } >> "$place" 2>/dev/null && { printf '%s' "$place"; return 0; }
  done
  return 1
}

# When the card takes writes again, a note kept on the Linux side is copied to the card, then removed from there.
note_copy_to_card() {
  local src="$VARLIB/install-problem.txt"
  [ -f "$src" ] || return 0
  as_root cat "$src" 2>/dev/null >> "$CARD/install-problem.txt" 2>/dev/null && as_root rm -f -- "$src" 2>/dev/null
  return 0
}

# Plain words for the screen: what the card said, in one sentence, and what to do.
card_reason() {
  case "$CARD_WRITE_REASON" in
    "") printf '%s' "" ;;
    "the card is read-only") printf '%s' "The games card is read-only right now. Turn the handheld off, put the card in your computer and use Check card in RetroMaxxed." ;;
    *) printf 'The card: %s.' "$CARD_WRITE_REASON" ;;
  esac
}

# Runs a command as root on the handheld. Tests run in the fake root, which needs no sudo.
as_root() {
  if [ -n "$FS" ] || [ "$(id -u)" = 0 ]; then
    "$@"
  else
    sudo -n "$@"
  fi
}

# Version of the installed start-up script, or 0.0.0 when there is none.
installed_version() {
  local v
  v=$(sed -n 's/^# Version: \(.*\)$/\1/p' "$BOOT_BIN" 2>/dev/null | head -n 1)
  [ -n "$v" ] || v=0.0.0
  printf '%s' "$v"
}

# True when version $1 is newer than $2 (dotted numbers).
version_newer() {
  local IFS=. i a b
  local -a x=($1) y=($2)
  for (( i = 0; i < 4; i++ )); do
    a=$((10#${x[i]:-0})) 2>/dev/null || return 1
    b=$((10#${y[i]:-0})) 2>/dev/null || return 1
    if [ "$a" -gt "$b" ]; then return 0; fi
    if [ "$a" -lt "$b" ]; then return 1; fi
  done
  return 1
}

# Installed means the start-up script is ours AND the last install did not say it failed (helper.json "installed": false),
# so a failed install is finished by opening the app again.
installed() {
  [ -f "$BOOT_BIN" ] && [ ! -L "$BOOT_BIN" ] && grep -q -e "$MARKER" -e "$LEGACY_MARKER" "$BOOT_BIN" || return 1
  [ -f "$CARD/helper.json" ] && [ ! -L "$CARD/helper.json" ] && grep -q '"installed": false' "$CARD/helper.json" && return 1
  return 0
}

# Checks that this handheld can write to its card: a small file is written, read back and removed. Sets
# CARD_WRITE_REASON (read-only, full, no permission, or "the write did not work") when it fails. Nothing else is touched.
CARD_WRITE_REASON=""
card_write_check() {
  local t="$CARD/write-test.rk3326-tmp" err rc back
  CARD_WRITE_REASON=""
  err=$( { mkdir -p -- "$CARD" && printf 'rk3326 write test\n' > "$t"; } 2>&1 ); rc=$?
  if [ "$rc" = 0 ]; then
    back=$(cat -- "$t" 2>/dev/null)
    [ "$back" = "rk3326 write test" ] || { rc=1; err="$err read back differently"; }
  fi
  rm -f -- "$t" 2>/dev/null
  if [ "$rc" = 0 ] && [ -e "$t" ]; then rc=1; err="$err could not be removed Read-only"; fi
  [ "$rc" = 0 ] && return 0
  case "$err" in
    *[Rr]ead-only*) CARD_WRITE_REASON="the card is read-only" ;;
    *[Nn]o\ space*|*[Ff]ull*) CARD_WRITE_REASON="the card is full" ;;
    *[Pp]ermission*|*[Dd]enied*) CARD_WRITE_REASON="this app has no permission to write to the card" ;;
    *) CARD_WRITE_REASON="the write did not work" ;;
  esac
  return 1
}

# The part that failed in the last install (the first one), and the sentence that says so.
INSTALL_PART=""
note_part() { [ -n "$INSTALL_PART" ] || INSTALL_PART="$1"; SAID="${SAID:+$SAID; }The $1 could not be written."; }
install_failure_text() {
  local why ro
  card_write_check
  ro=$(awk -v m="$ROMS_ROOT" '$2 == m { print $4 }' "$FS/proc/mounts" 2>/dev/null | head -n 1)
  case ",$ro," in *,ro,*) CARD_WRITE_REASON="the card is read-only" ;; esac
  why=$(card_reason)
  note_failure install >/dev/null
  printf 'The install did not finish. The %s could not be written. %s Open RetroMaxxed again from the Tools menu to finish it.' "${INSTALL_PART:-start-up parts}" "$why"
}

# Writes one journal line before the change it describes. Fields are tab separated.
journal() {
  as_root mkdir -p "$VARLIB" && as_root chmod 700 "$VARLIB" || return 1
  printf '%s\n' "$(IFS=$'\t'; printf '%s' "$*")" | as_root tee -a "$MANIFEST" >/dev/null
  # Test only: a power cut right after journal line N. Honoured only with a test root (see scripts/handheld-real-debian).
  if [ -n "$FS" ] && [ -n "${RK3326_STUDIO_TEST_CRASH_LINE:-}" ] && [ "$(wc -l < "$MANIFEST" | tr -d ' ')" = "$RK3326_STUDIO_TEST_CRASH_LINE" ]; then exit 137; fi
  return 0
}

# Writes a file of ours from text. Only replaces a file that already carries our name, and never one that is not ours.
put_file() { # text dest mode root(yes|no)
  local text="$1" dest="$2" mode="$3" use_root="$4" dir tmp
  if [ -e "$dest" ] && ! grep -q -e "$MARKER" -e "$LEGACY_MARKER" "$dest" 2>/dev/null; then
    say "Not changing $dest: it is not ours."
    return 1
  fi
  mkdir -p "$CARD" || return 1
  tmp="$CARD/app-tmp-$$-${dest##*/}"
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

# The start-up units. Their text is part of this file.
unit_before() {
  cat <<'RK3326_STUDIO_UNIT'
# RetroMaxxed: start-up units
[Unit]
Description=RetroMaxxed: backgrounds and screensaver, before EmulationStation
Before=emulationstation.service
After=local-fs.target
RequiresMountsFor=@@ROMS_ROOT@@

[Service]
Type=oneshot
ExecStart=/usr/local/bin/rk3326-studio-boot before
TimeoutStartSec=90

[Install]
WantedBy=multi-user.target
RK3326_STUDIO_UNIT
}

unit_volume() {
  cat <<'RK3326_STUDIO_UNIT'
# RetroMaxxed: start-up units
[Unit]
Description=RetroMaxxed: start-up volume, after EmulationStation
After=emulationstation.service
RequiresMountsFor=@@ROMS_ROOT@@

[Service]
Type=oneshot
ExecStart=/usr/local/bin/rk3326-studio-boot after
TimeoutStartSec=210

[Install]
WantedBy=emulationstation.service
RK3326_STUDIO_UNIT
}

default_settings() {
  cat <<'RK3326_STUDIO_SETTINGS'
# RetroMaxxed settings. Read at every start. Plain key=value lines; nothing here is run.
format=1
volume=
backgrounds=off
screensaver=0
recordGames=0
RK3326_STUDIO_SETTINGS
}

# Puts the start-up parts in place. Safe to run again: files already right are left alone.
install_payloads() {
  local failed=0
  INSTALL_PART=""
  mkdir -p "$CARD" "$STATE" || { note_part "card"; write_status false; return 1; }
  [ -f "$SETTINGS" ] || { default_settings > "$SETTINGS.tmp" && mv -f "$SETTINGS.tmp" "$SETTINGS"; }
  put_file "$PAYLOAD_BOOT" "$BOOT_BIN" 755 yes || { failed=1; note_part "start-up script"; }
  put_file "$(unit_before)" "$UNIT_DIR/rk3326-studio-before.service" 644 yes || { failed=1; note_part "first start-up service"; }
  put_file "$(unit_volume)" "$UNIT_DIR/rk3326-studio-volume.service" 644 yes || { failed=1; note_part "volume start-up service"; }
  put_file "$PAYLOAD_GAME_START" "$HOOK_START" 755 no || { failed=1; note_part "game-start script"; }
  put_file "$PAYLOAD_GAME_END" "$HOOK_END" 755 no || { failed=1; note_part "game-end script"; }
  as_root systemctl daemon-reload >/dev/null 2>&1
  # systemd makes this folder when the volume unit is first enabled into it. It is written down first, so removal
  # takes it back too (only when it is empty). A folder that was already there is left alone.
  wants="$UNIT_DIR/emulationstation.service.wants"
  if [ ! -e "$wants" ] && [ ! -L "$wants" ]; then journal mkdir system "$wants" || { failed=1; note_part "start-up service list"; }; fi
  as_root systemctl enable rk3326-studio-before.service rk3326-studio-volume.service >/dev/null 2>&1 || { failed=1; note_part "start-up services"; }
  # helper.json says installed only when every part is in place.
  if [ "$failed" = 0 ]; then write_status true; else write_status false; fi
  return "$failed"
}

install_all() {
  local failed=0
  note_copy_to_card
  remove_old_names
  install_payloads || failed=1
  if [ "$failed" = 0 ]; then
    say "RetroMaxxed installed. It takes effect at the next start."
    return 0
  fi
  say "$(install_failure_text)"
  return 1
}

# Earlier versions left separate tools behind. They go, but only the ones that carry our marker.
remove_old_names() {
  local name
  for name in "${OLD_TOOL_NAMES[@]}"; do
    if [ -f "$TOOLS_DIR/$name" ] && grep -q -e "$MARKER" -e "$LEGACY_MARKER" "$TOOLS_DIR/$name" 2>/dev/null; then
      rm -f -- "$TOOLS_DIR/$name"
    fi
  done
}

write_status() { # true or false: whether every part of the install is in place
  local tmp="$CARD/helper.json.tmp" yes=true
  [ "$1" = true ] || yes=false
  mkdir -p "$CARD" || return 1
  printf '{\n  "format": 1,\n  "version": "%s",\n  "installed": %s\n}\n' "$HELPER_VERSION" "$yes" > "$tmp" && mv -f -- "$tmp" "$CARD/helper.json"
}

remove_all() {
  local payload failed=0
  as_root systemctl disable rk3326-studio-before.service rk3326-studio-volume.service >/dev/null 2>&1
  payload=$(mktemp "${TMPDIR:-/tmp}/rk3326-undo.XXXXXX") || { say "Could not make a temporary file."; return 1; }
  printf '%s\n' "$PAYLOAD_BOOT" | sed "s|@@ROMS_ROOT@@|$ROMS_ROOT|g" > "$payload"
  as_root bash "$payload" undo
  rm -f -- "$payload"
  if as_root sh -c '[ -s "$1" ]' sh "$MANIFEST"; then
    say "Some changes could not be put back. Nothing else was removed. Open RetroMaxxed again to finish."
    return 1
  fi
  as_root rm -f "$BOOT_BIN" "$UNIT_DIR/rk3326-studio-before.service" "$UNIT_DIR/rk3326-studio-volume.service" 2>/dev/null
  remove_old_names
  as_root systemctl daemon-reload >/dev/null 2>&1
  # Temporary files left by a power cut while a file was being written (names end in .tmp or .rk3326-tmp, or start with app-tmp-).
  rm -f -- "$CARD"/app-tmp-* "$CARD"/*.tmp "$CARD"/*.rk3326-tmp 2>/dev/null
  rm -f -- "$HELP_FILE" "$HELP_FILE.tmp" 2>/dev/null
  rm -f -- "$CARD/settings.conf" "$CARD/helper.json" "$CARD/themes.conf" "$CARD/games.jsonl" \
    "$CARD/worked.txt" "$CARD/wifi-check.txt" "$CARD/wifi-check.txt.tmp" "$CARD/screen-effects.txt" "$CARD/screen-effects.txt.rk3326-tmp" \
    "$CARD/ssh-request.txt" "$CARD/ssh-answer.txt" "$CARD/ssh-answer.txt.rk3326-tmp" \
    "$CARD/handheld-changes.txt" "$CARD/handheld-changes.txt.rk3326-tmp" \
    "$CARD/console-report.txt" "$CARD/console-report.txt.rk3326-tmp" "$CARD/console-cores.txt" "$CARD/console-cores.txt.rk3326-tmp" 2>/dev/null
  rm -rf -- "$STATE" 2>/dev/null
  as_root rm -rf -- "$VARLIB" 2>/dev/null
  rm -f -- "$FS/dev/shm/rk3326-studio/current" "$FS/dev/shm/rk3326-studio/asleep" 2>/dev/null
  rm -f -- "$SCREEN_ALLOW_FILE" "$SCREEN_ALLOW_FILE.tmp" 2>/dev/null
  rmdir -- "$CARD/backgrounds" 2>/dev/null
  rmdir -- "$CARD" 2>/dev/null
  say "RetroMaxxed removed."
  rm -f -- "$SELF"
  return "$failed"
}

# ---- How much the app does for you (docs/maintainers/filling-in.md) ----

# Reads the answer into HELP_LEVEL ("auto" or "technical"). Returns 1 when there is none. The computer's answer is
# the help= line in settings.conf; without one, the handheld's own answer in help-level.txt is used. A settings file
# that is a link, too big, unreadable or has a help= line that is not one of the two words (or two of them) is damaged:
# that counts as not answered, and the handheld's own answer is not used then.
read_help_answer() {
  local f="$SETTINGS" n=0 v="" line size
  HELP_LEVEL=""
  HELP_SOURCE=""
  if [ -e "$f" ] || [ -L "$f" ]; then
    [ -f "$f" ] && [ ! -L "$f" ] || return 1
    size=$(wc -c < "$f" 2>/dev/null | tr -d ' ')
    case "$size" in ''|*[!0-9]*) return 1 ;; esac
    [ "$size" -le 4096 ] || return 1
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in help=*) n=$(( n + 1 )); v="${line#help=}" ;; esac
    done < "$f"
    if [ "$n" -gt 0 ]; then
      [ "$n" = 1 ] || return 1
      case "$v" in auto|technical) HELP_LEVEL="$v"; HELP_SOURCE=computer; return 0 ;; esac
      return 1
    fi
  fi
  f="$HELP_FILE"
  [ -f "$f" ] && [ ! -L "$f" ] || return 1
  line=$(head -n 1 "$f" 2>/dev/null)
  case "$line" in
    help=auto) HELP_LEVEL=auto; HELP_SOURCE=handheld ;;
    help=technical) HELP_LEVEL=technical; HELP_SOURCE=handheld ;;
    *) return 1 ;;
  esac
  return 0
}

# Saves the answer on the card, in a whole file swapped in at once. A power cut leaves the old answer or the new one.
save_help_answer() { # auto|technical
  local tmp="$HELP_FILE.tmp"
  [ ! -L "$HELP_FILE" ] || return 1
  mkdir -p "$CARD" || return 1
  printf 'help=%s\n' "$1" > "$tmp" && sync "$tmp" 2>/dev/null; mv -f -- "$tmp" "$HELP_FILE" || { rm -f -- "$tmp"; return 1; }
  sync 2>/dev/null
  return 0
}

# Asks once, before anything else is touched. Only the answer is saved; B, Escape or "Not now" changes nothing.
# The first choice is the suggested one ("Do it for me"); it is never picked for the person.
ask_help_level() {
  local choice rc word
  have_dialog || return 1
  choice=$(ui_menu "How much should the app do for you?
You can change it later in the desktop app." "Do it for me" "Let me decide")
  rc=$?
  [ "$rc" = 0 ] || return 1
  case "$choice" in
    "Do it for me") word=auto ;;
    "Let me decide") word=technical ;;
    *) return 1 ;;
  esac
  save_help_answer "$word" || { say "The answer could not be saved, so nothing was changed."; return 1; }
  HELP_LEVEL="$word"
  HELP_SOURCE=handheld
  return 0
}

# ---- The screens that the app itself shows ----

screen_update() {
  ui_yesno "A newer RetroMaxxed is on the card ($APP_VERSION). Update the start-up parts now?" no || return 0
  SAID=""
  if install_payloads; then
    ui_msg "Updated. The new version takes effect at the next start."
  else
    note_failure update >/dev/null
    ui_msg "The update did not finish. $(card_reason) Try again from the menu."
  fi
  return 0
}

screen_remove() {
  ui_yesno "Remove RetroMaxxed? Every change it made is put back. Your pictures and play records stay." no || return 0
  remove_all
  exit $?
}

# First run. "Do it for me" has one screen: the question, with Yes marked first. "Let me decide" shows the explanation first.
first_run() {
  if [ "$HELP_LEVEL" = auto ]; then
    # Adding our software is always asked: No is marked first in both ways, never a suggested Yes.
    if ui_yesno "Adds start-up settings and one Tools entry. Nothing changes until you say yes. Install?" no; then
      if install_all; then
        ui_msg "Installed. Settings take effect at the next start. Change them in the desktop app."
      else
        ui_msg "$(install_failure_text)"
      fi
    else
      ui_msg "Nothing was installed."
    fi
    return 0
  fi
  ui_msg "RetroMaxxed adds settings that apply at every start: start-up volume, background pictures, and recording of games that drop back to the menu. It also adds one entry to the Tools menu. Nothing changes until you say yes."
  # The question's default is No: nothing is installed unless the person chooses Yes.
  if ui_yesno "Install RetroMaxxed now?" no; then
    SAID=""
    if install_all; then
      ui_msg "Installed. Your settings take effect at the next start. Settings are changed in the desktop app."
    else
      ui_msg "$(install_failure_text)"
    fi
  else
    ui_msg "Nothing was installed."
  fi
  return 0
}

# The usual jobs come first when the person chose "Do it for me": the first item is the one A opens. Other screens keep
# their order. Only the order on the screen changes; each name still runs its own screen.
USUAL_FIRST=("Find a game" "Bring back a save" "Test this handheld" "Status")
menu_order() {
  local want name i found
  if [ "$HELP_LEVEL" != auto ]; then printf '%s\n' "${MENU_NAMES[@]}"; return 0; fi
  for want in "${USUAL_FIRST[@]}"; do
    for name in "${MENU_NAMES[@]}"; do [ "$name" = "$want" ] && printf '%s\n' "$name"; done
  done
  for name in "${MENU_NAMES[@]}"; do
    found=0
    for want in "${USUAL_FIRST[@]}"; do [ "$name" = "$want" ] && found=1; done
    [ "$found" = 1 ] || printf '%s\n' "$name"
  done
}

main_menu() {
  local -a items
  local choice i rc
  while true; do
    items=()
    while IFS= read -r i; do items+=("$i"); done < <(menu_order)
    if version_newer "$APP_VERSION" "$(installed_version)"; then items+=("Update"); fi
    items+=("Remove")
    # A longer list scrolls: say so, so Update and Remove at the bottom are found.
    if [ "${#items[@]}" -gt $(( UI_H - 6 )) ]; then
      choice=$(ui_menu "Choose an item. B goes back. More below: scroll down." "${items[@]}")
    else
      choice=$(ui_menu "Choose an item. B goes back." "${items[@]}")
    fi
    rc=$?
    [ "$rc" = 2 ] && return 1
    [ "$rc" = 0 ] || return 0
    case "$choice" in
      Update) screen_update ;;
      Remove) screen_remove ;;
      *)
        for i in "${!MENU_NAMES[@]}"; do
          if [ "${MENU_NAMES[$i]}" = "$choice" ]; then "${MENU_FUNCS[$i]}"; fi
        done
        ;;
    esac
  done
}

main() {
  case "$ROMS_ROOT" in
    /roms|/roms2) ;;
    *) say "RetroMaxxed: this must be run from the Tools menu of the games card."; return 1 ;;
  esac
  # Dialog needs the buttons. Without them, nothing is asked: say so briefly and leave.
  if have_dialog && ! start_ui; then
    cannot_read_buttons
    return 1
  fi
  # The card must take a write before anything else: a read-only or full card gets one screen, and nothing is tried.
  if ! card_write_check; then
    SAID="The card could not be written: $CARD_WRITE_REASON."
    note_failure "the card check" >/dev/null
    ui_msg "This handheld can't write to its card right now. Games can't save either.
Reason: $CARD_WRITE_REASON.
Take the card to your computer and open RetroMaxxed."
    return 1
  fi
  note_copy_to_card
  # The question comes first: until it is answered, nothing on the card is changed.
  if ! read_help_answer; then
    if ! ask_help_level; then
      ui_msg "Nothing was changed. You will be asked again the next time you open RetroMaxxed."
      return 0
    fi
  fi
  if [ -f "$SETTINGS" ] && [ ! -L "$SETTINGS" ] && grep -qx 'remove=1' "$SETTINGS"; then
    if ui_yesno "RetroMaxxed was asked to remove itself. Remove it now?" no; then
      remove_all
      return $?
    fi
  fi
  if ! installed; then
    first_run
    return 0
  fi
  main_menu
  return 0
}

#@@PAYLOADS@@

main
exit $?
