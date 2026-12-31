#!/bin/bash
# RetroMaxxed: rk3326-studio-boot
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Runs as root at every start, from two systemd services:
#   before  rk3326-studio-before.service, before EmulationStation: backgrounds, screensaver, RetroArch logs,
#           and the dArkOS boot-volume service is switched off while our volume setting is in use.
#   after   rk3326-studio-volume.service, after EmulationStation: sets the start-up volume.
# Every step reads the card's settings and changes only what the settings ask for. A missing, broken or huge
# settings file means nothing is done. Settings are parsed, never run. Nothing here waits for long.

# awk always counts in bytes here. Some systems have gawk, which counts in letters and refuses byte ranges otherwise.
awk() { LC_ALL=C command awk "$@"; }

FS="${RK3326_STUDIO_TEST_ROOT:-}"
ROMS_ROOT="@@ROMS_ROOT@@"
CARD="$FS$ROMS_ROOT/rk3326-studio"
SETTINGS="$CARD/settings.conf"
STATE="$CARD/state"
# The undo list and the originals of system files are root-only, so nothing on the card can change what undo does.
VARLIB="$FS/var/lib/rk3326-studio"
MANIFEST="$VARLIB/changes.tsv"
ORIGINALS="$VARLIB/originals"
HELPER_VERSION="@@HELPER_VERSION@@"
ES_SETTINGS="$FS/home/ark/.emulationstation/es_settings.cfg"
ASOUNDRC="$FS/home/ark/.asoundrc"
RETROARCH_CFGS=("$FS/home/ark/.config/retroarch/retroarch.cfg" "$FS/home/ark/.config/retroarch32/retroarch.cfg")
LOG_DIR="/dev/shm/rk3326-studio-log"
CLOCK_OK_AFTER=1704067200
# The app's start date (see BUILD_EPOCH in src/core/handheld.ts), and how far past it a saved time may be.
CLOCK_BUILD_EPOCH=@@BUILD_EPOCH@@
CLOCK_AHEAD=157680000
CLOCK_SEEN="$STATE/clock-seen.txt"
ZONEINFO="$FS/usr/share/zoneinfo"
LOCALTIME="$FS/etc/localtime"

# Emulator settings from the catalogue (data/handheld-settings.json), written in when the app is built. Fields:
# id|file|key|style|tag|values. The card can only pick an id from here and one of its values.
#@@HANDHELD_TABLE@@
declare -A CHOICES=()
CHOICE_NOTES=()
# The console list and sort order from the app (settings.conf "hidden=" and "sort=" lines). HIDDEN_SET is 1 when the line is there.
HIDDEN_SET=0
HIDDEN=""
SORT=""
# Every console folder the app knows, from data/consoles.json, written in when the app is built.
#@@CONSOLE_FOLDERS@@
# The duplicate rules as awk tables, from the same data as the desktop's (written in when the app is built).
#@@DUPLICATE_DEFINITIONS@@

# The games folder that holds Tools, settings and records ("roms" or "roms2"). Used for the card's own files only.
HOME_NAME="${ROMS_ROOT#/}"

# A folder holds a console when it has at least one plain sub-folder that is not a Tools, theme, BIOS or settings folder.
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

# A games folder other than the home one, only when it is really there: a plain folder (not a link), mounted where
# mountpoint can tell (not in a test root), and holding a console. An empty mount folder, with the card out, is "no card":
# nothing is read from it or written into it.
# Whether a folder is a mount point. Checked with mountpoint where it is there; a test root can name a stand-in with
# RK3326_STUDIO_TEST_MOUNTPOINT, honoured only when FS is set. No answer within 1 second means not mounted.
mount_check() { # folder
  local p="$1" cmd="mountpoint"
  if [ -n "$FS" ]; then
    cmd="${RK3326_STUDIO_TEST_MOUNTPOINT:-}"
    [ -n "$cmd" ] || return 0
  fi
  command -v "$cmd" >/dev/null 2>&1 || return 0
  if command -v timeout >/dev/null 2>&1; then timeout 1 "$cmd" -q "$p"; else "$cmd" -q "$p"; fi
}

games_card_ok() {
  local p="$1"
  [ -d "$p" ] && [ ! -L "$p" ] || return 1
  mount_check "$p" || return 1
  has_console_folder "$p"
}

# Prints "roms" or "roms2" for the other games folder when it is there. Returns 1 when there is none, or when it is the
# same folder as the home one.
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

VOLUME=""
BRIGHT=""
TIMEZONE=""
CLOCK_SAVED=""
BACKGROUNDS=off
SCREENSAVER=0
RECORD=0

say() { printf 'rk3326-studio: %s\n' "$*"; }

# ---- Settings ----

# Reads the settings file. Returns non-zero (do nothing) when it is missing, linked, huge or unreadable.
load_settings() {
  local size line value rest id
  [ -f "$SETTINGS" ] && [ ! -L "$SETTINGS" ] || return 1
  size=$(wc -c < "$SETTINGS" | tr -d ' ') || return 1
  case "$size" in ''|*[!0-9]*) return 1;; esac
  [ "$size" -le 4096 ] || return 1
  CHOICES=()
  HIDDEN_SET=0
  HIDDEN=""
  SORT=""
  THEME_CHOICE=""
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    case "$line" in
      set.*=*)
        rest=${line#set.}
        id=${rest%%=*}
        value=${rest#*=}
        case "$id" in [a-z]*) ;; *) continue ;; esac
        # Values may hold capitals (EmulationStation's UIMode is Full, Kiosk or Kid). Each one is still checked against the
        # catalogue's list of values before it is used.
        case "$id" in *[!a-z0-9_]*) continue ;; esac
        case "$value" in *[!A-Za-z0-9_.-]*) continue ;; esac
        CHOICES[$id]=$value
        ;;
      effect.*=*)
        rest=${line#effect.}
        id=${rest%%=*}
        value=${rest#*=}
        case "$id" in shader_nes|shader_snes|shader_gb|shader_md) ;; *) continue ;; esac
        effect_name_ok "$value" && CHOICES[$id]=$value
        ;;
      volume=*)
        value=${line#volume=}
        case "$value" in ''|[0-9]|[0-9][0-9]|100) VOLUME=$value;; esac
        ;;
      brightness=*)
        value=${line#brightness=}
        case "$value" in 2[0-9]|[3-9][0-9]|100) BRIGHT=$value;; esac
        ;;
      timezone=*)
        TIMEZONE=${line#timezone=}
        ;;
      clock=*)
        CLOCK_SAVED=${line#clock=}
        ;;
      backgrounds=*)
        value=${line#backgrounds=}
        case "$value" in off|every-start|every-day) BACKGROUNDS=$value;; esac
        ;;
      screensaver=*)
        value=${line#screensaver=}
        case "$value" in 0|1) SCREENSAVER=$value;; esac
        ;;
      recordGames=*)
        value=${line#recordGames=}
        case "$value" in 0|1) RECORD=$value;; esac
        ;;
      hidden=*)
        value=${line#hidden=}
        case "${value//;/}" in *[!a-z0-9_-]*) ;; *) HIDDEN_SET=1; HIDDEN=$value ;; esac
        ;;
      sort=*)
        value=${line#sort=}
        case "$value" in none|alpha|manufacturer|hardware|releaseDate) SORT=$value ;; esac
        ;;
      theme=*)
        value=${line#theme=}
        case "$value" in ''|.*) ;; *) printf '%s\n' "$value" | grep -qE '^[A-Za-z0-9_][A-Za-z0-9._ -]{0,79}$' && THEME_CHOICE=$value ;; esac
        ;;
    esac
  done < "$SETTINGS"
  return 0
}

# ---- Journal: every change is written down before it is made, so removal can put it back ----

journal() {
  mkdir -p "$VARLIB" && chmod 700 "$VARLIB" || return 1
  printf '%s\n' "$(IFS=$'\t'; printf '%s' "$*")" >> "$MANIFEST"
  # Test only: a power cut right after journal line N. Honoured only with a test root (see scripts/handheld-real-debian).
  if [ -n "$FS" ] && [ -n "${RK3326_STUDIO_TEST_CRASH_LINE:-}" ] && [ "$(wc -l < "$MANIFEST" | tr -d ' ')" = "$RK3326_STUDIO_TEST_CRASH_LINE" ]; then exit 137; fi
  return 0
}

# True when the journal already has this entry (group, kind, path, and key when given).
entry_exists() {
  [ -r "$MANIFEST" ] || return 1
  ENV_GROUP="$1" ENV_KIND="$2" ENV_PATH="$3" ENV_KEY="${4:-}" awk -F'\t' '
    $1 == ENVIRON["ENV_KIND"] && $2 == ENVIRON["ENV_GROUP"] && $3 == ENVIRON["ENV_PATH"] &&
      (ENVIRON["ENV_KEY"] == "" || $4 == ENVIRON["ENV_KEY"]) { found = 1 }
    END { exit !found }' "$MANIFEST"
}

# Makes sure a file or folder has reached the card, since a handheld is often just switched off.
flush() { sync -- "$1" 2>/dev/null || sync; }

# Writes an edited copy of a settings file, then swaps it in. The copy keeps the owner and permissions, because
# this runs as root and EmulationStation and RetroArch must still be able to save the file as user ark.
swap_key() { # file key style new
  local tmp="$1.rk3326-tmp"
  cp -p -- "$1" "$tmp" && edit_key "$1" "$2" "$3" "$4" > "$tmp" && flush "$tmp" && mv -f -- "$tmp" "$1" ||
    { rm -f -- "$tmp"; return 1; }
}

# Keeps the original of a file once, at `copy`, before it is first changed. Journals it.
keep_original() { # group path copy
  if entry_exists "$1" replaced "$2"; then return 0; fi
  # A copy that is already there is the true original, from before this system was installed. It is never replaced.
  if [ -e "$2" ] && [ ! -e "$3" ]; then
    cp -p -- "$2" "$3.tmp" && flush "$3.tmp" && mv -f -- "$3.tmp" "$3" || { rm -f -- "$3.tmp"; return 1; }
    flush "${3%/*}"
  fi
  journal replaced "$1" "$2" "$3"
}

# Paths the journal may name. The journal is root-only, but it is still checked: anything else is refused.
is_theme_picture() {
  case "$1" in
    "$FS"/roms/themes/*/*|"$FS"/roms2/themes/*/*) ;;
    *) return 1 ;;
  esac
  case "$1" in *.png|*.PNG|*.jpg|*.JPG|*.jpeg|*.JPEG) ;; *) return 1 ;; esac
  case "$1" in *..*) return 1 ;; esac
  [ ! -L "$1" ]
}

is_system_file() {
  case "$1" in
    "$FS/usr/local/bin/rk3326-studio-boot"|\
    "$FS/etc/systemd/system/rk3326-studio-before.service"|\
    "$FS/etc/systemd/system/rk3326-studio-volume.service"|\
    "$FS/home/ark/.emulationstation/scripts/game-start/rk3326-studio.sh"|\
    "$FS/home/ark/.emulationstation/scripts/game-end/rk3326-studio.sh"|\
    "$FS"/roms/tools/"RetroMaxxed "*.sh|"$FS"/roms2/tools/"RetroMaxxed "*.sh|"$FS"/roms/tools/"RK3326 Studio "*.sh|"$FS"/roms2/tools/"RK3326 Studio "*.sh) ;;
    *) return 1 ;;
  esac
  case "$1" in *..*) return 1 ;; esac
  [ ! -L "$1" ]
}

is_system_dir() {
  case "$1" in
    "$FS/home/ark/.emulationstation"|"$FS/home/ark/.emulationstation/scripts"|\
    "$FS/home/ark/.emulationstation/scripts/game-start"|"$FS/home/ark/.emulationstation/scripts/game-end"|\
    "$FS/home/ark/.emulationstation/collections"|"$FS/etc/systemd/system/emulationstation.service.wants") ;;
    *) return 1 ;;
  esac
  [ ! -L "$1" ]
}

is_key_file() {
  case "$1" in
    "$ES_SETTINGS"|"${RETROARCH_CFGS[0]}"|"${RETROARCH_CFGS[1]}") ;;
    "$FS"/roms/psp/ppsspp/PSP/SYSTEM/ppsspp.ini|"$FS"/roms/psp/ppsspp/PSP/SYSTEM/ppsspp.ini.sdl|\
    "$FS"/roms2/psp/ppsspp/PSP/SYSTEM/ppsspp.ini|"$FS"/roms2/psp/ppsspp/PSP/SYSTEM/ppsspp.ini.sdl) ;;
    "$FS/home/ark/.config/mupen64plus/mupen64plus.cfg"|"$FS/home/ark/.config/flycast/emu.cfg") ;;
    *) return 1 ;;
  esac
  [ ! -L "$1" ]
}

# True when the entry names only what this app may change. Anything else stays in the journal, untouched.
allowed_entry() { # kind group a b c d
  local kind="$1" group="$2" a="$3" b="$4"
  # The path checks apply to paths only. A key line in the journal is base64, which can contain "//"; it is checked by
  # its own pattern below, and its path is an exact match.
  if [ "$kind" != sshkey ]; then case "$a$b" in *..*|*//*) return 1 ;; esac; fi
  case "$kind" in
    replaced)
      if [ "$group" = timezone ]; then
        [ "$a" = "$LOCALTIME" ] || return 1
      else
        is_theme_picture "$a" || return 1
      fi
      case "$b" in
        "$ORIGINALS"/*) ;;
        *) is_theme_picture "$b" || return 1 ;;
      esac
      ;;
    added) is_system_file "$a" || return 1 ;;
    mkdir) is_system_dir "$a" || is_override_dir "$a" || return 1 ;;
    cfile)
      case "$a" in "$ES_COLLECTIONS"/custom-*.cfg) ;; *) return 1 ;; esac
      case "${a#"$ES_COLLECTIONS"/custom-}" in */*) return 1 ;; esac
      case "$b" in ''|*[!0-9a-f]*) return 1 ;; esac
      case "$c" in ''|roms|roms2) ;; *) return 1 ;; esac
      [ ! -L "$a" ] || return 1
      ;;
    nlend)
      # Only for the menu mode's settings file: the line break added before an appended UIMode line.
      [ "$a" = "$ES_SETTINGS" ] || return 1
      ;;
    clist)
      [ "$a" = "$ES_SETTINGS" ] || return 1
      case "$b" in ''|*,*) return 1 ;; esac
      case "$c" in created|existed) ;; *) return 1 ;; esac
      ;;
    sshkey)
      [ "$a" = "$SSH_AUTH" ] || return 1
      [[ "$b" =~ ^ssh-ed25519\ [A-Za-z0-9+/]{68}\ rk3326-studio$ ]] || return 1
      case "$c" in nl|created|-) ;; *) return 1 ;; esac
      ;;
    sshdir) [ "$a" = "$SSH_DIR" ] || return 1 ;;
    sshconf) [ "$a" = "$SSH_DROPIN" ] || return 1 ;;
    sshsvc)
      [ "$a" = ssh.service ] || return 1
      case "$b" in was-on|was-off) ;; *) return 1 ;; esac
      ;;
    sshown) [ "$a" = "$SSH_OWN" ] || return 1 ;;
    sshrun) [ "$a" = "$SSH_OWN_PID" ] || return 1 ;;
    bright)
      # The one brightness file under the backlight folder (see brightness_file). Its old value is a plain number.
      case "$a" in "$BRIGHT_ROOT"/*) ;; *) return 1 ;; esac
      case "${a#"$BRIGHT_ROOT"/}" in */brightness) ;; *) return 1 ;; esac
      case "${a#"$BRIGHT_ROOT"/}" in */*/*|''|/*) return 1 ;; esac
      case "$b" in ''|*[!0-9]*) return 1 ;; esac
      case "$c" in -) ;; *) return 1 ;; esac
      ;;
    ovnew) is_override_file "$a" || return 1 ;;
    bordnew)
      is_border_file "$a" || return 1
      case "$d" in ''|*[!0-9a-f]*) return 1 ;; esac
      [ "${#d}" -eq 64 ] || return 1
      ;;
    rmpnew)
      is_remap_file "$a" || return 1
      case "$d" in ''|*[!0-9a-f]*) return 1 ;; esac
      [ "${#d}" -eq 64 ] || return 1
      ;;
    ovkey)
      is_override_file "$a" || return 1
      case "$b" in ''|*[!A-Za-z0-9_]*) return 1 ;; esac
      if [ "$b" = video_shader ]; then
        shader_device_path_ok "$c" || return 1
      elif [ "$b" = input_overlay ]; then
        overlay_cfg_path_ok "$c" || return 1
      else
        case "$c" in ''|*[!A-Za-z0-9_]*) return 1 ;; esac
      fi
      case "$d" in nl|-) ;; *) return 1 ;; esac
      ;;
    ovold)
      is_override_file "$a" || return 1
      case "$b" in "$ORIGINALS"/*) ;; *) return 1 ;; esac
      ;;
    link)
      [ "$group" = timezone ] && [ "$a" = "$LOCALTIME" ] || return 1
      case "$b" in -) ;; ''|*[!A-Za-z0-9_./+-]*) return 1 ;; esac
      ;;
    key)
      is_key_file "$a" || return 1
      case "$c" in
        ra) case "$b" in ''|*[!A-Za-z0-9_]*) return 1 ;; esac ;;
        es)
          # EmulationStation's own names may have a dot, such as audio.persystem.
          case "$b" in ''|*[!A-Za-z0-9_.]*) return 1 ;; esac
          ;;
        ini:*)
          # Dots are allowed in ini keys only (Flycast's rend.Resolution). Sections may have a hyphen (Video-Rice).
          case "$b" in ''|*[!A-Za-z0-9_.]*) return 1 ;; esac
          case "$a" in
            */psp/ppsspp/PSP/SYSTEM/ppsspp.ini|*/psp/ppsspp/PSP/SYSTEM/ppsspp.ini.sdl) ;;
            */home/ark/.config/mupen64plus/mupen64plus.cfg|*/home/ark/.config/flycast/emu.cfg) ;;
            *) return 1 ;;
          esac
          case "${c#ini:}" in ''|*[!A-Za-z0-9_.-]*) return 1 ;; esac
          ;;
        *) return 1 ;;
      esac
      ;;
    service)
      case "$a" in
        boot_volume.service|rk3326-studio-before.service|rk3326-studio-volume.service) ;;
        *) return 1 ;;
      esac
      ;;
    *) return 1 ;;
  esac
  return 0
}

# Undoes one journal entry. Returns non-zero when it could not be done, so it stays in the journal.
undo_entry() { # kind group a b c d
  local kind="$1" group="$2" a="$3" b="$4" c="$5" d="$6" tmp want was_last
  if ! allowed_entry "$kind" "$group" "$a" "$b" "$c" "$d"; then
    say "left alone a journal entry that names something this app may not change"
    return 1
  fi
  case "$kind" in
    replaced)
      if [ -e "$b" ]; then
        case "$group" in
          theme:*) mv -f -- "$b" "$a" || return 1 ;;
          *)
            tmp="$a.rk3326-tmp"
            cp -p -- "$b" "$tmp" && mv -f -- "$tmp" "$a" || { rm -f -- "$tmp"; return 1; }
            rm -f -- "$b"
            ;;
        esac
      fi
      ;;
    added)
      rm -f -- "$a" || return 1
      ;;
    mkdir)
      rmdir -- "$a" 2>/dev/null
      ;;
    bright)
      # Puts back the value the screen had before the handheld set it. A file that has gone is left alone.
      [ -f "$a" ] || return 0
      printf '%s' "$b" > "$a" 2>/dev/null || return 1
      ;;
    ovnew)
      [ -e "$a" ] || return 0
      if [ -n "$d" ] && [ "$d" != - ]; then
        # Written by the rewind-only version: removed only while it still holds what the app wrote.
        if [ "$(file_sha "$a")" = "$d" ]; then rm -f -- "$a" || return 1; return 0; fi
        say "left alone a rewind file that was changed after the app made it"
        return 0
      fi
      # Removed only when nothing is left in it. A file with the person's own lines in it is kept.
      if [ -f "$a" ] && [ ! -L "$a" ] && ! grep -q '[^[:space:]]' "$a"; then rm -f -- "$a" || return 1; fi
      ;;
    rmpnew|bordnew)
      # Removed only while it still holds what the app wrote. A file the person changed is kept and reported.
      # A copy left by a power cut before the swap (the .rk3326-tmp file) goes too, when it is the one the app wrote.
      tmp="$a.rk3326-tmp"
      if [ -f "$tmp" ] && [ ! -L "$tmp" ] && [ "$(file_sha "$tmp")" = "$d" ]; then rm -f -- "$tmp" || return 1; fi
      [ -e "$a" ] || [ -L "$a" ] || return 0
      if [ -f "$a" ] && [ ! -L "$a" ] && [ "$(file_sha "$a")" = "$d" ]; then rm -f -- "$a" || return 1; return 0; fi
      say "left alone a remap file that was changed after the app made it"
      return 0
      ;;
    ovkey)
      # Takes back exactly the line the app added. A line the person changed is left alone and the entry is dropped.
      [ -f "$a" ] || return 0
      want="$b = \"$c\""
      if ! grep -qxF -- "$want" "$a"; then
        say "left alone a setting in an override file that was changed after the app set it"
        return 0
      fi
      was_last=0
      [ "$(tail -n 1 -- "$a")" = "$want" ] && was_last=1
      tmp="$a.rk3326-tmp"
      awk -v want="$want" '{ lines[NR] = $0 } END {
        last = 0
        for (i = 1; i <= NR; i++) if (lines[i] == want) last = i
        for (i = 1; i <= NR; i++) if (i != last) print lines[i]
      }' "$a" > "$tmp" || { rm -f -- "$tmp"; return 1; }
      # The app added a line break before its line when the file had none at the end: that break goes too.
      if [ "$d" = nl ] && [ "$was_last" = 1 ]; then
        head -c -1 -- "$tmp" > "$tmp.2" && mv -f -- "$tmp.2" "$tmp" || { rm -f -- "$tmp" "$tmp.2"; return 1; }
      fi
      flush "$tmp"
      mv -f -- "$tmp" "$a" || { rm -f -- "$tmp"; return 1; }
      ;;
    ovold)
      # Put back exactly from the copy kept before the change, only while the file still holds what the app wrote.
      [ -f "$a" ] || return 0
      if [ "$(file_sha "$a")" != "$d" ]; then
        say "left alone a rewind file that was changed after the app set it"
        return 0
      fi
      [ -f "$b" ] || return 1
      tmp="$a.rk3326-tmp"
      cp -p -- "$b" "$tmp" && flush "$tmp" && mv -f -- "$tmp" "$a" || { rm -f -- "$tmp"; return 1; }
      rm -f -- "$b"
      ;;
    link)
      # Puts back the link that was there, or removes the one we made when there was none.
      if [ "$b" = - ]; then
        if [ -L "$a" ]; then rm -f -- "$a" || return 1; fi
      else
        tmp="$a.rk3326-tmp"
        rm -f -- "$tmp"
        ln -s -- "$b" "$tmp" && mv -f -- "$tmp" "$a" || { rm -f -- "$tmp"; return 1; }
      fi
      ;;
    key)
      [ -f "$a" ] || return 0
      case "$a" in
        */psp/ppsspp/PSP/SYSTEM/ppsspp.ini|*/psp/ppsspp/PSP/SYSTEM/ppsspp.ini.sdl)
          ppsspp_running && { say "PPSSPP is running, so its settings are put back at the next start."; return 1; }
          ;;
        */home/ark/.config/mupen64plus/mupen64plus.cfg)
          pgrep -x mupen64plus >/dev/null 2>&1 && { say "Mupen64Plus is running, so its settings are put back at the next start."; return 1; }
          ;;
        */home/ark/.config/flycast/emu.cfg)
          pgrep -x flycast >/dev/null 2>&1 && { say "Flycast is running, so its settings are put back at the next start."; return 1; }
          ;;
      esac
      # A setting from the app goes back only while it still holds the value the app set. Otherwise the person changed
      # it, and it is left alone; the journal entry is dropped so that removal can finish.
      case "$group" in
        handheld:*)
          if ! handheld_ours "$group" "$a" "$b" "$c"; then
            # The original is already there (a run stopped before the change): nothing to put back.
            [ "$(key_line "$a" "$b" "$c")" = "$d" ] && return 0
            say "left alone an emulator setting that was changed after the app set it"
            return 0
          fi
          ;;
      esac
      swap_key "$a" "$b" "$c" "$d" || return 1
      ;;
    nlend)
      # Takes back the one line break the app added before its UIMode line, when the file still ends with a break.
      [ -f "$a" ] && [ ! -L "$a" ] || return 0
      [ -z "$(tail -c1 -- "$a")" ] || return 0
      tmp="$a.rk3326-tmp"
      head -c -1 -- "$a" > "$tmp" && flush "$tmp" && mv -f -- "$tmp" "$a" || { rm -f -- "$tmp"; return 1; }
      ;;
    cfile)
      # A collection file goes only while it still has the bytes this app wrote. A changed one is kept, and the record ends.
      if [ -f "$a" ] && [ ! -L "$a" ]; then
        if [ "$(collection_hash "$a")" = "$b" ]; then
          rm -f -- "$a" || return 1
        else
          say "kept a collection file that was changed on the handheld"
        fi
      fi
      ;;
    clist)
      if [ -f "$a" ] && custom_list_has "$b"; then
        es_file_ok "$a" || return 1
        if [ "$c" = created ]; then edit_custom_list remove "$b" drop || return 1
        else edit_custom_list remove "$b" keep || return 1; fi
      fi
      ;;
    sshkey)
      # Takes back exactly our line, the last copy of it. Other lines, including other keys, are kept as they are.
      [ -f "$a" ] || return 0
      grep -qxF -- "$b" "$a" || return 0
      tmp="$a.rk3326-tmp"
      was_last=0
      [ "$(tail -n 1 -- "$a")" = "$b" ] && was_last=1
      awk -v want="$b" '{ lines[NR] = $0 } END {
        last = 0
        for (i = 1; i <= NR; i++) if (lines[i] == want) last = i
        for (i = 1; i <= NR; i++) if (i != last) print lines[i]
      }' "$a" > "$tmp" || { rm -f -- "$tmp"; return 1; }
      # The line break added before our line (for a file that had none at its end) goes too.
      if [ "$c" = nl ] && [ "$was_last" = 1 ]; then
        head -c -1 -- "$tmp" > "$tmp.2" && mv -f -- "$tmp.2" "$tmp" || { rm -f -- "$tmp" "$tmp.2"; return 1; }
      fi
      flush "$tmp"
      # Written into the same file, so its owner and mode stay as they were.
      cat -- "$tmp" > "$a" || { rm -f -- "$tmp"; return 1; }
      rm -f -- "$tmp"
      # A file this stage made, and that is now empty, goes too.
      if [ "$c" = created ] && [ ! -s "$a" ]; then rm -f -- "$a" || return 1; fi
      ;;
    sshdir)
      rmdir -- "$a" 2>/dev/null
      ;;
    sshconf)
      # Only our own file goes; a file with another first line is left alone.
      if [ -f "$a" ] && [ ! -L "$a" ] && head -n 1 -- "$a" | grep -qxF -- "$SSH_HEADER"; then
        rm -f -- "$a" || return 1
      fi
      ;;
    sshsvc)
      # A service that was running before is restarted after the settings are back (see ssh_after_undo).
      if [ "$b" = was-on ]; then SSH_RESTART_AFTER=1; return 0; fi
      timeout 15 systemctl stop ssh.service >/dev/null 2>&1 || return 1
      ;;
    sshrun)
      # Our own copy of the service: stopped only when the process is ours (see ssh_own_stop). Undone before the folder.
      ssh_own_stop || return 1
      ;;
    sshown)
      # Our own folder: only the files this stage wrote, then the folder itself when nothing else is in it.
      rm -f -- "$SSH_OWN_CANDIDATE" "$SSH_OWN_CONF" "$SSH_OWN_PID" || return 1
      rmdir -- "$a" 2>/dev/null
      ;;
    service)
      if [ "$b" = enabled ]; then
        timeout 20 systemctl enable "$a" >/dev/null 2>&1 || return 1
      else
        timeout 20 systemctl disable "$a" >/dev/null 2>&1 || return 1
      fi
      ;;
    *) return 1 ;;
  esac
  return 0
}

# Undoes the journal entries whose group matches the pattern $1, except group $2. Newest first.
restore_matching() {
  local pattern="$1" skip="${2:-}" i n kind group a b c d tmp
  local -a lines=() drop=()
  [ -r "$MANIFEST" ] || return 0
  mapfile -t lines < "$MANIFEST"
  n=${#lines[@]}
  for (( i = n - 1; i >= 0; i-- )); do
    IFS=$'\t' read -r kind group a b c d <<< "${lines[$i]}"
    case "$group" in $pattern) ;; *) continue ;; esac
    if [ -n "$skip" ] && [ "$group" = "$skip" ]; then continue; fi
    if undo_entry "$kind" "$group" "$a" "$b" "$c" "$d"; then drop[i]=1; fi
  done
  tmp="$MANIFEST.tmp"
  : > "$tmp" || return 1
  for (( i = 0; i < n; i++ )); do
    [ -n "${drop[i]:-}" ] || printf '%s\n' "${lines[$i]}" >> "$tmp"
  done
  mv -f -- "$tmp" "$MANIFEST"
}

# ---- Settings files that EmulationStation and RetroArch read ----

# Accepts only the bare list of settings lines that EmulationStation writes. Anything else is left alone.
es_file_ok() {
  local size
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  size=$(wc -c < "$1" | tr -d ' ') || return 1
  case "$size" in ''|*[!0-9]*) return 1 ;; esac
  [ "$size" -le 65536 ] || return 1
  ! grep -vqE '^(<\?xml version="1\.0"\?>|[[:space:]]*<(bool|int|float|string) name="[^"<>]*" value="[^"<>]*" />[[:space:]]*|[[:space:]]*)$' "$1"
}

# Writes the file with one key line replaced by `new` (or removed when new is "-"; appended when absent).
edit_key() { # file key style new
  case "$3" in ini:*) edit_ini_key "$1" "$2" "$3" "$4"; return ;; esac
  ENV_KEY="$2" ENV_STYLE="$3" ENV_NEW="$4" awk '
    BEGIN { k = ENVIRON["ENV_KEY"]; st = ENVIRON["ENV_STYLE"]; nl = ENVIRON["ENV_NEW"]; done = 0 }
    {
      if (st == "es") hit = index($0, "name=\"" k "\"") > 0
      else hit = (index($0, k) == 1 && substr($0, length(k) + 1) ~ /^[ \t]*=/)
      if (hit) { if (!done && nl != "-") print nl; done = 1; next }
      print
    }
    END { if (!done && nl != "-") print nl }' "$1"
}

# ---- PPSSPP's ini: [Section] lines and Key = value lines ----

# One awk program for reading and editing. Only the first key line in the named section counts; other sections and
# other sections' keys are never touched. Line endings (CRLF) and a byte-order mark at the start of the file are kept.
# ENV_MODE "print" prints the key's text (without CR) and stops; "edit" prints the whole file with the key replaced,
# or removed when ENV_NEW is "-". A key that is not there changes nothing: nothing is ever added.
INI_AWK='
BEGIN { bom = ENVIRON["ENV_BOM"]; sec = ENVIRON["ENV_SEC"]; k = ENVIRON["ENV_KEY"]; nl = ENVIRON["ENV_NEW"]; mode = ENVIRON["ENV_MODE"]; cur = ""; done = 0 }
{
  body = $0; cr = ""; head = ""
  if (substr(body, length(body), 1) == "\r") { cr = "\r"; body = substr(body, 1, length(body) - 1) }
  if (NR == 1 && index(body, bom) == 1) { head = bom; body = substr(body, length(bom) + 1) }
  if (body ~ /^\[.*\]$/) cur = substr(body, 2, length(body) - 2)
  else if (!done && cur == sec && index(body, k) == 1 && substr(body, length(k) + 1) ~ /^[ \t]*=/) {
    done = 1
    if (mode == "print") { print body; exit }
    if (nl != "-") print head nl cr
    next
  }
  if (mode == "edit") print $0
}'

# The text of a key's line in an ini section, without its CR. Prints nothing when the key is not there.
ini_key_line() { # file key style
  LC_ALL=C ENV_BOM=$'\xef\xbb\xbf' ENV_SEC="${3#ini:}" ENV_KEY="$2" ENV_NEW="" ENV_MODE=print awk "$INI_AWK" "$1"
}

# True for a PPSSPP ini small enough to read, and a plain file (not a link).
ini_file_ok() {
  local size
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  size=$(wc -c < "$1" | tr -d ' ') || return 1
  case "$size" in ''|*[!0-9]*) return 1 ;; esac
  [ "$size" -le 262144 ]
}

# Writes the ini file with one key replaced (or removed when new is "-"). Keeps a missing final newline missing.
edit_ini_key() { # file key style new
  local file="$1" key="$2" sec="${3#ini:}" new="$4" bom=$'\xef\xbb\xbf'
  if [ -n "$(tail -c1 -- "$file")" ]; then
    LC_ALL=C ENV_BOM="$bom" ENV_SEC="$sec" ENV_KEY="$key" ENV_NEW="$new" ENV_MODE=edit awk "$INI_AWK" "$file" | head -c -1
  else
    LC_ALL=C ENV_BOM="$bom" ENV_SEC="$sec" ENV_KEY="$key" ENV_NEW="$new" ENV_MODE=edit awk "$INI_AWK" "$file"
  fi
}

# PPSSPP's binary, which the launcher starts. While it runs, its settings files are not touched.
ppsspp_running() { pgrep -x PPSSPPSDL >/dev/null 2>&1 || pgrep -x PPSSPP >/dev/null 2>&1; }

# True while the emulator that reads this setting file is running. Its file is not written then.
emulator_name() { # file
  case "$1" in
    ppsspp) printf 'PPSSPP' ;;
    mupen64plus) printf 'Mupen64Plus' ;;
    flycast) printf 'Flycast' ;;
    *) printf 'The emulator' ;;
  esac
}

emulator_busy() { # file
  case "$1" in
    ppsspp) ppsspp_running ;;
    mupen64plus) pgrep -x mupen64plus >/dev/null 2>&1 ;;
    flycast) pgrep -x flycast >/dev/null 2>&1 ;;
    *) return 1 ;;
  esac
}

# Sets one key line in a file, journaling the old line first. style is es, ra or ini:<Section>.
set_key() { # group file key style new
  local group="$1" file="$2" key="$3" style="$4" new="$5" old
  [ -f "$file" ] && [ ! -L "$file" ] || return 0
  case "$style" in
    es)
      es_file_ok "$file" || { say "$file is not in the expected form; left alone"; return 1; }
      old=$(grep -m1 -F "name=\"$key\"" "$file")
      ;;
    ini:*)
      ini_file_ok "$file" || { say "$file is not a size this app reads; left alone"; return 1; }
      old=$(ini_key_line "$file" "$key" "$style")
      ;;
    *) old=$(grep -m1 -E "^$key[[:space:]]*=" "$file") ;;
  esac
  [ -n "$old" ] || old="-"
  [ "$old" = "$new" ] && return 0
  entry_exists "$group" key "$file" "$key" || journal key "$group" "$file" "$key" "$style" "$old" || return 1
  swap_key "$file" "$key" "$style" "$new"
}

# ---- Start-up volume ----

# ---- Starting brightness ----
#
# The screen's brightness is the backlight's own value in sysfs, from 0 to its maximum. The app sets it at each start,
# after the volume, to a percentage of the maximum (20 to 100). Only one backlight folder is used: a board with none, or
# two, is left alone and the card is told. The value the screen had is journalled before the write, so "off" or removing
# the app puts it back. A value that cannot be read or written is left as it is, and the card is told.
BRIGHT_ROOT="$FS/sys/class/backlight"

bright_note() { # text
  mkdir -p "$CARD" 2>/dev/null
  printf '%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "Brightness: $1" >> "$CARD/handheld-changes.txt"
}

# Prints the one brightness file, or prints nothing and fails when there is not exactly one backlight folder with both files.
brightness_file() {
  local -a dirs=()
  local dir
  for dir in "$BRIGHT_ROOT"/*; do [ -d "$dir" ] && dirs+=("$dir"); done
  [ "${#dirs[@]}" = 1 ] || return 1
  [ -f "${dirs[0]}/brightness" ] && [ -f "${dirs[0]}/max_brightness" ] || return 1
  printf '%s/brightness' "${dirs[0]}"
}

# Sets the screen to a percentage (20 to 100) of its maximum, journalling the old value first.
set_brightness() { # percent
  local pct="$1" path max old raw
  path=$(brightness_file) || { bright_note "this handheld has no single backlight folder, so it is left as it is."; return 0; }
  max=$(cat -- "${path%/brightness}/max_brightness" 2>/dev/null)
  old=$(cat -- "$path" 2>/dev/null)
  case "$max" in ''|*[!0-9]*) bright_note "the maximum could not be read, so it is left as it is."; return 0 ;; esac
  case "$old" in ''|*[!0-9]*) bright_note "the current value could not be read, so it is left as it is."; return 0 ;; esac
  [ "$max" -ge 10 ] || { bright_note "the maximum is too small to use, so it is left as it is."; return 0; }
  raw=$(( (max * pct + 99) / 100 ))
  [ "$raw" = "$old" ] && return 0
  if ! entry_exists brightness bright "$path"; then journal bright brightness "$path" "$old" - || return 0; fi
  if ! printf '%s' "$raw" > "$path" 2>/dev/null; then bright_note "could not be set. The old value stays."; return 0; fi
  return 0
}

# Puts back the value the app set, when the card no longer asks for one. Does nothing when the journal has no such entry.
brightness_back() {
  [ -r "$MANIFEST" ] && grep -q "^bright"$'\t'"brightness"$'\t' "$MANIFEST" || return 0
  restore_matching brightness
}

set_volume() {
  local v="$1" card
  grep -qsF bluealsa "$ASOUNDRC" && return 0
  if grep -qsF softvol "$ASOUNDRC"; then
    timeout 5 amixer -q sset Master "$v%" >/dev/null 2>&1
  elif grep -qsF 'slave.pcm "dmixer"' "$ASOUNDRC"; then
    timeout 5 amixer -q sset Playback "$v%" >/dev/null 2>&1
  else
    card=$(timeout 5 aplay -l 2>/dev/null | sed -n 's/^card \([0-9][0-9]*\).*rk817.*/\1/p' | head -n 1)
    [ -n "$card" ] || card=0
    timeout 5 amixer -c "$card" -q sset Playback "$v%" >/dev/null 2>&1
  fi
  return 0
}

# The boot-volume service that dArkOSen ships would fight ours, so it is switched off while we set the volume.
switch_dark_os_volume() {
  local state
  state=$(timeout 5 systemctl is-enabled boot_volume.service 2>/dev/null)
  if [ -n "$VOLUME" ]; then
    if [ "$state" = enabled ] && ! entry_exists volume service boot_volume.service; then
      journal service volume boot_volume.service enabled || return 0
      timeout 20 systemctl disable boot_volume.service >/dev/null 2>&1
    fi
  else
    restore_matching volume
  fi
}

# ---- Time zone chosen in the app ----

# A zone name the handheld can use: letters, digits, _ + - and / only, no "..", and a file inside the zone folder. Some
# zones are links to a newer name (Asia/Calcutta is Asia/Kolkata), so a link is fine when it stays inside that folder.
# The name is never run or echoed; a bad one is only reported.
zone_name_ok() { # name
  local name="$1" base real
  case "$name" in ''|/*|-*|*..*|*//*|*/) return 1 ;; esac
  printf '%s\n' "$name" | grep -qE '^[A-Za-z0-9_+/-]{1,80}$' || return 1
  base=$(readlink -f -- "$ZONEINFO") && real=$(readlink -f -- "$ZONEINFO/$name") || return 1
  case "$real" in "$base"/*) [ -f "$real" ] ;; *) return 1 ;; esac
}

# Makes /etc/localtime a link to the zone the card asks for, the way dArkOS sets it: the link is written next to it and
# then renamed over it. The original is journaled first (a link's target, or a copy of a plain file), so removal puts
# it back. Nothing is done when the zone is already the one asked for. An empty setting gives back the original.
apply_timezone() {
  local name="$TIMEZONE" target old="" tmp journaled=0 link="$LOCALTIME"
  if [ -z "$name" ]; then
    restore_matching timezone
    return 0
  fi
  if ! zone_name_ok "$name"; then
    CHOICE_NOTES+=("The time zone in settings.conf is not one this handheld has, so the handheld's time zone was left as it was.")
    write_choice_notes
    return 0
  fi
  target="/usr/share/zoneinfo/$name"
  if [ -L "$link" ]; then
    old=$(readlink -- "$link") || old=""
    [ "$old" = "$target" ] && return 0
  fi
  mkdir -p "$ORIGINALS" 2>/dev/null
  entry_exists timezone link "$link" && journaled=1
  entry_exists timezone replaced "$link" && journaled=1
  if [ -e "$link" ] && [ ! -L "$link" ]; then
    keep_original timezone "$link" "$ORIGINALS/localtime.rk3326-original" ||
      { CHOICE_NOTES+=("The handheld's time zone could not be set: its original could not be kept. It was left as it was."); write_choice_notes; return 0; }
  elif [ "$journaled" = 0 ]; then
    journal link timezone "$link" "${old:--}" "$target" ||
      { CHOICE_NOTES+=("The handheld's time zone could not be set. It was left as it was."); write_choice_notes; return 0; }
  fi
  tmp="$link.rk3326-tmp"
  rm -f -- "$tmp"
  if ln -s -- "$target" "$tmp" && mv -f -- "$tmp" "$link"; then
    flush "${link%/*}"
  else
    rm -f -- "$tmp"
    CHOICE_NOTES+=("The handheld's time zone could not be set. It was left as it was.")
    write_choice_notes
  fi
  return 0
}

# ---- Clock from this card ----

# Only a saved time that is digits, at least 2024 and at most five years after the app's start date. Anything else is refused.
clock_valid() { # epoch
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  [ "${#1}" -le 12 ] || return 1
  [ "$1" -ge "$CLOCK_OK_AFTER" ] && [ "$1" -le $(( CLOCK_BUILD_EPOCH + CLOCK_AHEAD )) ]
}

# The last time seen at the end of a game, when the file is there and sound. Prints nothing otherwise.
clock_read_seen() {
  local v=""
  [ -f "$CLOCK_SEEN" ] && [ ! -L "$CLOCK_SEEN" ] || return 0
  v=$(head -c 13 "$CLOCK_SEEN" 2>/dev/null | tr -d '\r\n') || return 0
  clock_valid "$v" && printf '%s' "$v"
  return 0
}

# The time now, and the one call that changes the clock. Tests replace date; nothing else here touches the clock.
clock_now() { date +%s 2>/dev/null; }
clock_set() { date -u -s "@$1" >/dev/null 2>&1; }

# Removes the last-seen time. Used when the choice is off, and by Undo and Remove. The clock itself stays as it is.
clock_forget() {
  rm -f -- "$CLOCK_SEEN" 2>/dev/null
}

# Sets the clock to the later of the saved time and the last time seen, and only when it is EARLIER than that. Once the
# clock is past it, nothing is set. The result is checked: a clock that did not move is reported, never as success.
apply_clock() {
  local saved="$CLOCK_SAVED" seen="" target now after
  if [ -z "$saved" ]; then
    clock_forget
    return 0
  fi
  if ! clock_valid "$saved"; then
    CHOICE_NOTES+=("The saved clock time in settings.conf is not one this handheld can use, so the clock was left as it was.")
    write_choice_notes
    return 0
  fi
  seen=$(clock_read_seen)
  target=$saved
  if [ -n "$seen" ] && [ "$seen" -gt "$target" ]; then target=$seen; fi
  # The clock may be far in the past (a clock with no battery), so only digits are checked here, not the range.
  now=$(clock_now)
  case "$now" in ''|*[!0-9]*|?????????????*) now="" ;; esac
  if [ -z "$now" ]; then
    CHOICE_NOTES+=("The handheld's clock could not be read, so it was left as it was.")
    write_choice_notes
    return 0
  fi
  [ "$now" -ge "$target" ] && return 0
  clock_set "$target"
  after=$(clock_now)
  case "$after" in ''|*[!0-9]*) after=0 ;; esac
  if [ "${#after}" -le 12 ] && [ "$after" -ge "$target" ]; then return 0; fi
  CHOICE_NOTES+=("The handheld's clock could not be set from this card. It was left as it was.")
  write_choice_notes
  return 0
}

# Strips the clock line from settings.conf, for Undo and Remove. A link or a missing file is left alone.
clock_remove_line() {
  local tmp="$SETTINGS.rk3326-tmp"
  [ -f "$SETTINGS" ] && [ ! -L "$SETTINGS" ] || return 0
  grep -q '^clock=' "$SETTINGS" || return 0
  grep -v '^clock=' "$SETTINGS" > "$tmp" && cat "$tmp" > "$SETTINGS" && rm -f -- "$tmp" || rm -f -- "$tmp"
}

# ---- Theme: the menu's theme, chosen in the desktop app (settings.conf "theme=") ----

# Sets the menu's ThemeSet only when the chosen theme is still on the card with a readable theme.xml. Otherwise the
# menu's own theme is put back from the journal, so an earlier choice never stays behind. No "theme=" line means the
# journal's original line goes back, exactly as it was before the app changed it.
apply_theme() {
  local name="$THEME_CHOICE" dir=""
  if [ -z "$name" ]; then
    restore_matching themeset
    return 0
  fi
  dir=$(theme_dir "$name") || dir=""
  if [ -n "$dir" ] && [ -f "$dir/theme.xml" ] && [ ! -L "$dir/theme.xml" ] && [ -r "$dir/theme.xml" ] && [ -s "$dir/theme.xml" ]; then
    set_key themeset "$ES_SETTINGS" ThemeSet es "<string name=\"ThemeSet\" value=\"$name\" />" ||
      { CHOICE_NOTES+=("The theme $name could not be set in es_settings.cfg. The menu keeps its own theme."); write_choice_notes; }
  else
    CHOICE_NOTES+=("The theme $name is not on the card with a readable theme.xml, so the menu keeps its own theme.")
    restore_matching themeset
    write_choice_notes
  fi
  return 0
}

# ---- Backgrounds ----

# The theme in use, from EmulationStation's settings. Prints nothing when it can't be read or is unsafe.
theme_in_use() {
  local name
  [ -f "$ES_SETTINGS" ] && [ ! -L "$ES_SETTINGS" ] || return 0
  name=$(sed -n 's/^.*<string name="ThemeSet" value="\([^"]*\)".*$/\1/p' "$ES_SETTINGS" | head -n 1)
  case "$name" in
    ''|.*|*/*|*\\*) return 0 ;;
  esac
  printf '%s\n' "$name" | grep -qE '^[A-Za-z0-9._ -]{1,80}$' && printf '%s\n' "$name"
  return 0
}

# A relative path inside a theme: plain parts only, no links, nothing that could leave the folder.
safe_rel() {
  case "$1" in
    ''|/*|*/|*//*|*\\*|*:*|*$'\n'*|*$'\t'*|*$'\r'*) return 1 ;;
  esac
  local part IFS=/
  for part in $1; do
    case "$part" in ''|.|..) return 1 ;; esac
  done
  return 0
}

# Finds the theme folder on the card. Only real folders under the games partitions' themes folders qualify.
theme_dir() {
  local name="$1" base other=""
  local -a bases=("$FS$ROMS_ROOT/themes")
  other=$(other_games_root) && bases+=("$FS/$other/themes")
  for base in "${bases[@]}"; do
    [ -d "$base" ] && [ ! -L "$base" ] || continue
    if [ -d "$base/$name" ] && [ ! -L "$base/$name" ]; then
      printf '%s\n' "$base/$name"
      return 0
    fi
  done
  return 1
}

# No link on the way to the file, below the theme folder.
no_links_below() { # theme dir, relative path
  local dir="$1" rel="$2" acc="" part
  local IFS=/
  for part in $rel; do
    acc="${acc:+$acc/}$part"
    [ ! -L "$dir/$acc" ] || return 1
  done
  return 0
}

# Picture names in the card's backgrounds folder, sorted. Only plain picture files; links are skipped.
pictures() {
  local f n
  for f in "$CARD/backgrounds/"*; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    n=${f##*/}
    case "$n" in *$'\n'*|*$'\t'*) continue ;; esac
    case "$n" in
      *.png|*.PNG|*.jpg|*.JPG|*.jpeg|*.JPEG) printf '%s\n' "$n" ;;
    esac
  done | LC_ALL=C sort
}

# Today's date, or nothing when the clock is clearly wrong (a handheld has no clock battery).
clock_day() {
  local now
  now=$(date +%s)
  [ "$now" -ge "$CLOCK_OK_AFTER" ] 2>/dev/null || return 0
  date +%Y-%m-%d
}

# Prints the picture to use now: the next in order, or the same one for every-day within a day.
next_picture() { # mode
  local mode="$1" last_day="" last_name="" today count i found=-1 next n
  local -a list=()
  mapfile -t list < <(pictures)
  count=${#list[@]}
  [ "$count" -gt 0 ] || return 1
  if [ -r "$STATE/last-picture.txt" ]; then
    IFS=$'\t' read -r last_day last_name < "$STATE/last-picture.txt"
  fi
  today=$(clock_day)
  if [ "$mode" = every-day ] && [ -n "$today" ] && [ "$today" = "$last_day" ]; then
    for n in "${list[@]}"; do
      if [ "$n" = "$last_name" ]; then printf '%s\n' "$n"; return 0; fi
    done
  fi
  for (( i = 0; i < count; i++ )); do
    if [ "${list[$i]}" = "$last_name" ]; then found=$i; break; fi
  done
  next=$(( (found + 1) % count ))
  printf '%s\t%s\n' "${today:--}" "${list[$next]}" > "$STATE/last-picture.tmp" && mv -f -- "$STATE/last-picture.tmp" "$STATE/last-picture.txt"
  printf '%s\n' "${list[$next]}"
}

# Places listed for a theme in themes.conf, one per line: confidence<TAB>relative path.
places_for() {
  [ -f "$CARD/themes.conf" ] && [ ! -L "$CARD/themes.conf" ] || return 0
  ENV_THEME="$1" awk -F'\t' '$1 == "place" && $2 == ENVIRON["ENV_THEME"] && ($3 == "high" || $3 == "medium") { print $3 "\t" $4 }' "$CARD/themes.conf"
}

apply_backgrounds() { # theme
  local theme="$1" dir pick src conf rel path copy base tmp
  dir=$(theme_dir "$theme") || return 0
  pick=$(next_picture "$BACKGROUNDS") || return 0
  src="$CARD/backgrounds/$pick"
  while IFS=$'\t' read -r conf rel; do
    safe_rel "$rel" || continue
    no_links_below "$dir" "$rel" || continue
    path="$dir/$rel"
    [ -f "$path" ] && [ ! -L "$path" ] || continue
    base=${path##*/}
    case "$base" in
      *.?*) ;;
      *) continue ;;
    esac
    copy="${path%/*}/${base%.*}.rk3326-original.${base##*.}"
    keep_original "theme:$theme" "$path" "$copy" || { say "could not keep the original of $rel"; continue; }
    cmp -s -- "$src" "$path" && continue
    tmp="$path.rk3326-tmp"
    if cp -- "$src" "$tmp" && mv -f -- "$tmp" "$path"; then
      :
    else
      rm -f -- "$tmp"
      say "could not write $rel"
    fi
  done < <(places_for "$theme")
}

# ---- Emulator settings chosen in the app ----

# Only table rows are used. A value is set only when the table lists it for that setting.
table_row() { # id
  local row
  for row in "${HANDHELD_TABLE[@]}"; do
    [ "${row%%|*}" = "$1" ] && { printf '%s\n' "$row"; return 0; }
  done
  return 1
}

# The files a table entry names. "retroarch" is both RetroArch folders, 32-bit and 64-bit.
setting_files() { # file
  local root
  case "$1" in
    retroarch) printf '%s\n' "${RETROARCH_CFGS[@]}" ;;
    es_settings) printf '%s\n' "$ES_SETTINGS" ;;
    mupen64plus) printf '%s\n' "$FS/home/ark/.config/mupen64plus/mupen64plus.cfg" ;;
    flycast) printf '%s\n' "$FS/home/ark/.config/flycast/emu.cfg" ;;
    ppsspp)
      # Both files: the launcher copies ppsspp.ini.sdl over ppsspp.ini at each start, and back on exit. Either card.
      for root in roms roms2; do
        [ -d "$FS/$root/psp/ppsspp/PSP/SYSTEM" ] && [ ! -L "$FS/$root/psp/ppsspp/PSP/SYSTEM" ] || continue
        mount_check "$FS/$root" || continue
        printf '%s\n' "$FS/$root/psp/ppsspp/PSP/SYSTEM/ppsspp.ini" "$FS/$root/psp/ppsspp/PSP/SYSTEM/ppsspp.ini.sdl"
      done
      ;;
  esac
}

# The line a value is written as, in the style of its file.
setting_line() { # style tag key value
  case "$1" in
    es) printf '<%s name="%s" value="%s" />' "$2" "$3" "$4" ;;
    ini:*)
      # PPSSPP writes its booleans as True and False. The card and the catalogue say true and false.
      case "$4" in
        true) printf '%s = True' "$3" ;;
        false) printf '%s = False' "$3" ;;
        *) printf '%s = %s' "$3" "$4" ;;
      esac
      ;;
    *) printf '%s = "%s"' "$3" "$4" ;;
  esac
}

# The line that holds a key in a file now, or nothing when the file has no such key.
key_line() { # file key style
  case "$3" in
    es) grep -m1 -F "name=\"$2\"" "$1" ;;
    ini:*) ini_key_line "$1" "$2" "$3" ;;
    *) grep -m1 -E "^$2[[:space:]]*=" "$1" ;;
  esac
}

# True when the key in the file still holds the line the app set for this group (group is handheld:<id>:<value>).
handheld_ours() { # group file key style
  case "$1" in handheld:console_core:*) console_ours "$@"; return ;; esac
  local rest id value row tid tfile tkey tstyle ttag tvalues
  rest=${1#handheld:}
  id=${rest%%:*}
  value=${rest#*:}
  row=$(table_row "$id") || return 1
  IFS='|' read -r tid tfile tkey tstyle ttag tvalues <<< "$row"
  [ "$tkey" = "$3" ] && [ "$tstyle" = "$4" ] || return 1
  [ "$(key_line "$2" "$3" "$4")" = "$(setting_line "$tstyle" "$ttag" "$tkey" "$value")" ]
}

# The group of the journal's key entry for this file and key, when its group starts with the prefix. Prints nothing otherwise.
journal_group() { # file key prefix
  [ -r "$MANIFEST" ] || return 0
  ENV_P="$1" ENV_K="$2" ENV_PFX="$3" awk -F'\t' '
    $1 == "key" && $3 == ENVIRON["ENV_P"] && $4 == ENVIRON["ENV_K"] && index($2, ENVIRON["ENV_PFX"]) == 1 { print $2; exit }' "$MANIFEST"
}

# The original line the journal kept for this group, file and key. Prints nothing when there is no entry.
journal_old() { # group file key
  [ -r "$MANIFEST" ] || return 0
  ENV_G="$1" ENV_P="$2" ENV_K="$3" awk -F'\t' '
    $1 == "key" && $2 == ENVIRON["ENV_G"] && $3 == ENVIRON["ENV_P"] && $4 == ENVIRON["ENV_K"] { print $6; exit }' "$MANIFEST"
}

# True when one of the paths is a plain file (not a link).
any_plain_file() {
  local f
  for f in "$@"; do [ -f "$f" ] && [ ! -L "$f" ] && return 0; done
  return 1
}

in_list() { # value list
  local v
  for v in $2; do [ "$v" = "$1" ] && return 0; done
  return 1
}

# Sets, changes and takes away the emulator settings the card asks for. Nothing is added to a file that lacks the key:
# that is written in handheld-changes.txt instead. Waits while RetroArch runs.
apply_emulator_settings() {
  local row tid tfile tkey tstyle ttag tvalues want f expected g blocked id
  local -a files=()
  CHOICE_NOTES=()
  if pgrep -x retroarch >/dev/null 2>&1 || pgrep -x retroarch32 >/dev/null 2>&1; then
    CHOICE_NOTES+=("RetroArch is running, so the emulator settings wait for the next start.")
    write_choice_notes
    return 0
  fi
  for id in "${!CHOICES[@]}"; do
    # Screen effects are not in the table: apply_core_overrides writes them, and checks each preset is on the handheld.
    case "$id" in shader_nes|shader_snes|shader_gb|shader_md) continue ;; esac
    table_row "$id" >/dev/null || CHOICE_NOTES+=("$id is not in the list of settings, so it is left alone.")
  done
  for row in "${HANDHELD_TABLE[@]}"; do
    IFS='|' read -r tid tfile tkey tstyle ttag tvalues <<< "$row"
    # The menu mode has its own step (apply_ui_mode), because a missing line there means Full, not "leave it out".
    [ "$tfile" = es_settings ] && continue
    if emulator_busy "$tfile"; then
      CHOICE_NOTES+=("$tid: $(emulator_name "$tfile") is running, so it is changed at the next start.")
      continue
    fi
    want=${CHOICES[$tid]:-}
    if [ -n "$want" ] && ! in_list "$want" "$tvalues"; then
      CHOICE_NOTES+=("$tid: $want is not one of its values, so it is left as it is.")
      want=""
    fi
    expected=""
    [ -n "$want" ] && expected=$(setting_line "$tstyle" "$ttag" "$tkey" "$want")
    # A file whose setting was changed by the person after the app set it is left alone, now and at removal.
    blocked="|"
    files=()
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      files+=("$f")
      g=$(journal_group "$f" "$tkey" "handheld:$tid:")
      if [ -n "$g" ] && [ "$g" != "handheld:$tid:$want" ] && ! handheld_ours "$g" "$f" "$tkey" "$tstyle"; then
        blocked="$blocked$f|"
        CHOICE_NOTES+=("$tid: $tkey was changed in ${f#"$FS"} after the app set it, so it is left as it is.")
      fi
    done < <(setting_files "$tfile")
    # PPSSPP's two files move together: when the person changed one, neither is written.
    if [ "$tfile" = ppsspp ] && [ "$blocked" != "|" ]; then
      for f in "${files[@]}"; do blocked="$blocked$f|"; done
    fi
    # Take back what was set for another value (only while it is still ours), then set the wanted one.
    restore_matching "handheld:$tid:*" "handheld:$tid:$want"
    [ -n "$want" ] || continue
    if [ "$tfile" = ppsspp ] && ! any_plain_file "${files[@]}"; then
      CHOICE_NOTES+=("$tid: no PPSSPP settings file was found on the games cards (PPSSPP may not have been run yet), so nothing was changed.")
      continue
    fi
    # The per-console settings (rewind_core, shape_core) are written by apply_core_overrides, not by the file loop here.
    if [ "$tfile" != ppsspp ] && [ "$tfile" != rewind_core ] && [ "$tfile" != shape_core ] && ! any_plain_file "${files[@]}"; then
      CHOICE_NOTES+=("$tid: $(emulator_name "$tfile") has no settings file yet (it may not have been run), so nothing was changed.")
      continue
    fi
    for f in "${files[@]}"; do
      case "$blocked" in *"|$f|"*) continue ;; esac
      if [ ! -f "$f" ] || [ -L "$f" ]; then
        CHOICE_NOTES+=("$tid: ${f#"$FS"} is missing or is a link, so nothing was changed in it.")
        continue
      fi
      if [ -z "$(key_line "$f" "$tkey" "$tstyle")" ]; then
        CHOICE_NOTES+=("$tid: $tkey is not in ${f#"$FS"}, so it was not added. Set it in the emulator instead.")
        continue
      fi
      # Already set by us: nothing to do. Our entry but the original line still there: a run stopped before the change,
      # so the change is made now. Any other line: the person changed it, so it is left alone.
      if entry_exists "handheld:$tid:$want" key "$f" "$tkey"; then
        cur=$(key_line "$f" "$tkey" "$tstyle")
        [ "$cur" = "$expected" ] && continue
        if [ "$cur" != "$(journal_old "handheld:$tid:$want" "$f" "$tkey")" ] && [ "$(journal_old "handheld:$tid:$want" "$f" "$tkey")" != "-" ]; then
          CHOICE_NOTES+=("$tid: $tkey was changed in ${f#"$FS"} after the app set it, so it is left as it is.")
          continue
        fi
      fi
      set_key "handheld:$tid:$want" "$f" "$tkey" "$tstyle" "$expected" ||
        CHOICE_NOTES+=("$tid: could not be set in ${f#"$FS"}. The file is left as it was.")
    done
  done
  write_choice_notes
  return 0
}

# Writes what the app could not do to handheld-changes.txt on the card, in plain words. Removed when there is nothing to say.
write_choice_notes() {
  local file="$CARD/handheld-changes.txt" tmp="$CARD/handheld-changes.txt.rk3326-tmp"
  [ -d "$CARD" ] && [ ! -L "$file" ] || return 0
  if [ "${#CHOICE_NOTES[@]}" -eq 0 ]; then
    [ -f "$file" ] && rm -f -- "$file"
    return 0
  fi
  { printf '%s\n' "The handheld app could not do these emulator settings. Nothing else was changed." "${CHOICE_NOTES[@]}"; } > "$tmp" &&
    mv -f -- "$tmp" "$file" || rm -f -- "$tmp"
}

# ---- Menu mode: Full, Kiosk or Kid (EmulationStation's UIMode, set in the app) ----

# A missing UIMode line means Full, so Full never adds a line. Kiosk and Kid are written as a line when it is missing.
# This step runs before the menu opens and never needs the Tools menu, which Kid mode can hide.
# Safety net: after MENU_KID_LIMIT starts in Kid mode, a request file that someone put on the card by hand (see
# docs/handheld-helper.md) turns Kid off. It stays off until the choice on the card is changed away from Kid.
MENU_KID_LIMIT=5
MENU_FULL_REQUEST="$CARD/menu-full-request"
MENU_KID_STARTS="$STATE/menu-kid-starts.txt"
MENU_SAFETY="$STATE/menu-safety.txt"

# Writes a whole small file (a count or a marker) in one step, through a copy.
write_small() { # path text
  mkdir -p -- "${1%/*}" || return 1
  printf '%s\n' "$2" > "$1.rk3326-tmp" && flush "$1.rk3326-tmp" && mv -f -- "$1.rk3326-tmp" "$1" || { rm -f -- "$1.rk3326-tmp"; return 1; }
}

apply_ui_mode() {
  local want="${CHOICES[ui_mode]:-}" eff="" starts=0 cur expected old
  if [ "$want" != Kid ]; then
    rm -f -- "$MENU_KID_STARTS" "$MENU_SAFETY"
  fi
  if [ "$want" = Kid ] && [ -f "$MENU_SAFETY" ]; then
    eff=Full
    CHOICE_NOTES+=("Menu mode: Kid is off, because the safety net turned it off. Choose Full, then Kid again on the computer to turn it back on.")
  elif [ "$want" = Kid ]; then
    starts=$(cat -- "$MENU_KID_STARTS" 2>/dev/null | tr -cd '0-9' | head -c 6)
    starts=$(( ${starts:-0} + 1 ))
    if [ "$starts" -ge "$MENU_KID_LIMIT" ] && [ -f "$MENU_FULL_REQUEST" ] && [ ! -L "$MENU_FULL_REQUEST" ]; then
      rm -f -- "$MENU_FULL_REQUEST"
      write_small "$MENU_SAFETY" Kid || CHOICE_NOTES+=("Menu mode: the safety net could not be written, so Kid stays on this start.")
      rm -f -- "$MENU_KID_STARTS"
      eff=Full
      CHOICE_NOTES+=("Menu mode: Kid was turned off after $starts starts, because the request file for Full was on the card. Choose Full, then Kid again on the computer to turn it back on.")
    else
      write_small "$MENU_KID_STARTS" "$starts" || CHOICE_NOTES+=("Menu mode: the start count could not be written. Kid is still applied.")
      eff=Kid
    fi
  else
    eff=$want
  fi
  if [ -z "$eff" ]; then
    # No choice on the card: anything the app set is put back, as for the emulator settings.
    restore_matching 'handheld:ui_mode:*'
    write_choice_notes
    return 0
  fi
  restore_matching 'handheld:ui_mode:*' "handheld:ui_mode:$eff"
  if ! es_file_ok "$ES_SETTINGS"; then
    CHOICE_NOTES+=("Menu mode: es_settings.cfg is missing, a link or not in the expected form, so nothing was changed.")
    write_choice_notes
    return 0
  fi
  cur=$(key_line "$ES_SETTINGS" UIMode es)
  # Full with no line is the menu's own default: nothing to write.
  if [ -z "$cur" ] && [ "$eff" = Full ]; then
    write_choice_notes
    return 0
  fi
  expected=$(setting_line es string UIMode "$eff")
  [ "$cur" = "$expected" ] && { write_choice_notes; return 0; }
  # The app set this before, and the line is neither what it set nor what was there first: the person changed it. A
  # run that stopped before the change finds the original line (or none, which the journal keeps as "-") and finishes it.
  if entry_exists "handheld:ui_mode:$eff" key "$ES_SETTINGS" UIMode; then
    old=$(journal_old "handheld:ui_mode:$eff" "$ES_SETTINGS" UIMode)
    [ "$old" = "-" ] && old=""
    if [ "$cur" != "$old" ]; then
      CHOICE_NOTES+=("Menu mode: UIMode was changed in es_settings.cfg after the app set it, so it is left as it is.")
      write_choice_notes
      return 0
    fi
  fi
  # A file with no line break at its end gets one from the append: journaled first, so undo takes it back after the line.
  if [ -z "$cur" ] && [ -n "$(tail -c1 -- "$ES_SETTINGS")" ] && ! entry_exists "handheld:ui_mode:$eff" key "$ES_SETTINGS" UIMode; then
    journal nlend "handheld:ui_mode:$eff" "$ES_SETTINGS" || { CHOICE_NOTES+=("Menu mode: could not be set in es_settings.cfg. The file is left as it was."); write_choice_notes; return 0; }
  fi
  set_key "handheld:ui_mode:$eff" "$ES_SETTINGS" UIMode es "$expected" ||
    CHOICE_NOTES+=("Menu mode: could not be set in es_settings.cfg. The file is left as it was.")
  write_choice_notes
  return 0
}

# ---- Emulator and core for each console (set in the app) ----

# EmulationStation reads "<system>.emulator" and "<system>.core" from es_settings.cfg. A value that is missing or not
# listed falls back to the first one in es_systems.cfg. The app reports what it finds (console-report.txt), and the
# card asks for one "system<TAB>emulator<TAB>core" line per console (console-cores.txt). Both values of a console are
# checked against the system list first; only then is either one written. Undo puts back what was there before.
CONSOLE_REPORT="$CARD/console-report.txt"
CONSOLE_CHOICE="$CARD/console-cores.txt"
ES_SYSTEMS_HOME="$FS/home/ark/.emulationstation/es_systems.cfg"
ES_SYSTEMS_ETC="$FS/etc/emulationstation/es_systems.cfg"

# A system, emulator or core name: lower-case letters, digits and underscores only, at most 40 characters.
console_name_ok() {
  case "$1" in ''|*[!a-z0-9_]*) return 1 ;; esac
  [ "${#1}" -le 40 ]
}

# The system list EmulationStation reads: ~/.emulationstation first, then /etc, as EmulationStation looks.
es_systems_file() {
  if [ -f "$ES_SYSTEMS_HOME" ]; then printf '%s\n' "$ES_SYSTEMS_HOME"; else printf '%s\n' "$ES_SYSTEMS_ETC"; fi
}

# Prints "system<TAB>emulator<TAB>core" for each core the system list names. Prints nothing and returns non-zero when
# the file is missing, a link, too big, or cut off (no closing tag). Nothing is guessed.
es_systems_cores() { # file
  local f="$1" size
  [ -f "$f" ] && [ ! -L "$f" ] || return 1
  size=$(wc -c < "$f" | tr -d ' ') || return 1
  case "$size" in ''|*[!0-9]*) return 1 ;; esac
  [ "$size" -le 1048576 ] || return 1
  grep -q '</systemList>' "$f" || return 1
  tr '\n\r\t' '   ' < "$f" | awk '
    {
      s = $0
      while (match(s, /<system>|<name>[^<]*<\/name>|<emulator name="[^"]*"|<core[^>]*>[^<]*<\/core>/)) {
        tok = substr(s, RSTART, RLENGTH)
        s = substr(s, RSTART + RLENGTH)
        if (tok == "<system>") { sys = ""; emu = "" }
        else if (tok ~ /^<name>/) { if (sys == "") { t = tok; sub(/^<name>/, "", t); sub(/<\/name>$/, "", t); sys = t } }
        else if (tok ~ /^<emulator name=/) { emu = tok; sub(/^<emulator name="/, "", emu); sub(/".*$/, "", emu) }
        else { c = tok; sub(/^<core[^>]*>/, "", c); sub(/<\/core>$/, "", c); if (sys != "" && emu != "") print sys "\t" emu "\t" c }
      }
    }'
}

# The value of a console key in es_settings.cfg, or nothing when it is not there.
console_value() { # key
  [ -f "$ES_SETTINGS" ] || return 0
  key_line "$ES_SETTINGS" "$1" es | sed -n 's/.* value="\([^"]*\)".*/\1/p' | head -n 1
}

# Writes console-report.txt: what the system list offers and the current values. Written only when it changed.
write_console_report() {
  local listed sort_sys sys emu core cur_e cur_c os status=ok out
  listed=$(es_systems_cores "$(es_systems_file)") || { status=unreadable; listed=""; }
  os=$(sed -n 's/^PRETTY_NAME="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$FS/etc/os-release" 2>/dev/null | head -n 1 | tr -cd 'A-Za-z0-9 ._()-' | head -c 80)
  out="format=1"$'\n'"status=$status"$'\n'"os=$os"
  while IFS=$'\t' read -r sys emu core; do
    console_name_ok "$sys" && console_name_ok "$emu" && console_name_ok "$core" || continue
    out+=$'\n'"listed=$sys"$'\t'"$emu"$'\t'"$core"
  done <<< "$listed"
  sort_sys=$(printf '%s\n' "$listed" | cut -f1 | sort -u)
  while IFS= read -r sys; do
    console_name_ok "$sys" || continue
    cur_e=$(console_value "$sys.emulator"); cur_c=$(console_value "$sys.core")
    console_name_ok "$cur_e" || cur_e="-"
    console_name_ok "$cur_c" || cur_c="-"
    out+=$'\n'"current=$sys"$'\t'"$cur_e"$'\t'"$cur_c"
  done <<< "$sort_sys"
  if [ "$(cat -- "$CONSOLE_REPORT" 2>/dev/null)" != "$out" ]; then
    write_small "$CONSOLE_REPORT" "$out" || CHOICE_NOTES+=("The console report could not be written to the card.")
  fi
}

# Every system that the journal holds a console value for (names only).
journal_console_systems() {
  [ -r "$MANIFEST" ] || return 0
  awk -F'\t' '$1 == "key" && index($2, "handheld:console_core:") == 1 { s = substr($2, 23); sub(/:.*/, "", s); print s }' "$MANIFEST" | sort -u
}

# The journal groups for one console key (system and part), such as handheld:console_core:snes:core:snes9x.
journal_console_groups() { # system part
  [ -r "$MANIFEST" ] || return 0
  awk -F'\t' -v p="handheld:console_core:$1:$2:" '$1 == "key" && index($2, p) == 1 { print $2 }' "$MANIFEST" | sort -u
}

# True when the key still holds the line the app set for this group (handheld:console_core:<system>:<part>:<value>).
console_ours() { # group file key style
  local rest sys part value
  rest=${1#handheld:console_core:}
  sys=${rest%%:*}; rest=${rest#*:}
  part=${rest%%:*}; value=${rest#*:}
  [ "$3" = "$sys.$part" ] && [ "$4" = es ] || return 1
  [ "$(key_line "$2" "$3" es)" = "$(setting_line es string "$3" "$value")" ]
}

# True when every value the app set for this console key still holds what the app set. Otherwise the person changed it.
console_part_free() { # system part
  local g
  while IFS= read -r g; do
    [ -n "$g" ] || continue
    console_ours "$g" "$ES_SETTINGS" "$1.$2" es || return 1
  done < <(journal_console_groups "$1" "$2")
  return 0
}

# Writes one console's emulator and core, or neither. A value the person changed after the app set it is left alone.
console_set_pair() { # system emulator core
  local sys="$1" emu="$2" core="$3" part value cur group
  local -a parts=(emulator core)
  local -a values=("$emu" "$core")
  local i wrote=0
  for i in 0 1; do
    part=${parts[$i]}; value=${values[$i]}
    cur=$(key_line "$ES_SETTINGS" "$sys.$part" es)
    [ "$cur" = "$(setting_line es string "$sys.$part" "$value")" ] && [ -z "$(journal_console_groups "$sys" "$part")" ] && continue
    if ! console_part_free "$sys" "$part"; then
      CHOICE_NOTES+=("$sys $part was changed in es_settings.cfg after the app set it, so $sys was left as it is.")
      return 0
    fi
  done
  for i in 0 1; do
    part=${parts[$i]}; value=${values[$i]}
    group="handheld:console_core:$sys:$part:$value"
    # The values the app set before for this key go back first, so the original is what gets journaled next.
    restore_matching "handheld:console_core:$sys:$part:*"
    cur=$(key_line "$ES_SETTINGS" "$sys.$part" es)
    [ "$cur" = "$(setting_line es string "$sys.$part" "$value")" ] && continue
    wrote=1
    if [ -z "$cur" ] && [ -n "$(tail -c1 -- "$ES_SETTINGS")" ] && ! entry_exists "$group" key "$ES_SETTINGS" "$sys.$part"; then
      journal nlend "$group" "$ES_SETTINGS" || { CHOICE_NOTES+=("$sys could not be set in es_settings.cfg. The file is left as it was."); restore_matching "handheld:console_core:$sys:*"; return 0; }
    fi
    if ! set_key "$group" "$ES_SETTINGS" "$sys.$part" es "$(setting_line es string "$sys.$part" "$value")"; then
      CHOICE_NOTES+=("$sys could not be set in es_settings.cfg. The file is left as it was.")
      restore_matching "handheld:console_core:$sys:*"
      return 0
    fi
  done
  [ "$wrote" = 1 ] && CHOICE_NOTES+=("$sys: emulator $emu, core $core, set in es_settings.cfg. Removing the choice on the computer puts the old values back.")
  return 0
}

# Applies console-cores.txt. A missing file puts back every value the app set. A damaged file, or a system list that
# can't be read, changes nothing and says why. A choice the system list does not offer is skipped with its reason.
apply_console_cores() {
  local line sys emu core extra listed rest
  local -a rows=() chosen=()
  if [ ! -e "$CONSOLE_CHOICE" ] && [ ! -L "$CONSOLE_CHOICE" ]; then
    restore_matching 'handheld:console_core:*'
    return 0
  fi
  if [ -L "$CONSOLE_CHOICE" ] || [ ! -f "$CONSOLE_CHOICE" ] || [ "$(wc -c < "$CONSOLE_CHOICE" | tr -d ' ')" -gt 4096 ]; then
    CHOICE_NOTES+=("Emulator per console: console-cores.txt is not a plain file this app reads, so nothing was changed.")
    return 0
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [ -n "$line" ] || continue
    IFS=$'\t' read -r sys emu core extra <<< "$line"
    if ! console_name_ok "$sys" || ! console_name_ok "$emu" || ! console_name_ok "$core" || [ -n "$extra" ]; then
      CHOICE_NOTES+=("Emulator per console: a line in console-cores.txt is not a valid choice, so nothing was changed.")
      return 0
    fi
    case " ${chosen[*]} " in *" $sys "*) CHOICE_NOTES+=("Emulator per console: $sys is named twice in console-cores.txt, so nothing was changed."); return 0 ;; esac
    chosen+=("$sys")
    rows+=("$sys"$'\t'"$emu"$'\t'"$core")
  done < "$CONSOLE_CHOICE"
  listed=$(es_systems_cores "$(es_systems_file)") || {
    CHOICE_NOTES+=("Emulator per console: the system list (es_systems.cfg) is missing or damaged, so nothing was changed.")
    return 0
  }
  es_file_ok "$ES_SETTINGS" || {
    CHOICE_NOTES+=("Emulator per console: es_settings.cfg is missing, a link or not in the expected form, so nothing was changed.")
    return 0
  }
  # Consoles the app set before and that the card no longer chooses go back to their old values.
  while IFS= read -r sys; do
    [ -n "$sys" ] || continue
    case " ${chosen[*]} " in *" $sys "*) ;; *) restore_matching "handheld:console_core:$sys:*" ;; esac
  done < <(journal_console_systems)
  for rest in "${rows[@]}"; do
    IFS=$'\t' read -r sys emu core <<< "$rest"
    if ! printf '%s\n' "$listed" | grep -Fxq "$sys"$'\t'"$emu"$'\t'"$core"; then
      CHOICE_NOTES+=("$sys: $emu with $core is not on this card, so it was not changed.")
      continue
    fi
    console_set_pair "$sys" "$emu" "$core"
  done
  return 0
}

# ---- Consoles the menu shows or hides, and its sort order (set in the app) ----

# The value of a key in EmulationStation's settings file. Prints nothing when the key is not there.
es_value() { # key
  key_line "$ES_SETTINGS" "$1" es | sed -n 's/.* value="\([^"]*\)".*/\1/p' | head -n 1
}

# Writes the menu's hidden list and sort order when the card asks for them. Runs only in the "before" stage, because
# EmulationStation rewrites its settings when it closes. A name in the menu's list that the app does not know is kept
# as it is, so a console hidden on the handheld stays hidden. Known names are set from the card. At least one console
# that is on the card must stay visible. A missing key is never added: a note is written instead.
apply_console_menu() {
  local current entry f merged visible=0 present=0 sort_new other root
  local -a out=() wanted=() entries=() roots=("$FS$ROMS_ROOT")
  if [ "$HIDDEN_SET" = 1 ]; then
    if ! es_file_ok "$ES_SETTINGS" || [ -z "$(key_line "$ES_SETTINGS" HiddenSystems es)" ]; then
      CHOICE_NOTES+=("Consoles to hide: HiddenSystems is not in es_settings.cfg, so it was not added. Hide them in the menu instead.")
    else
      current=$(es_value HiddenSystems)
      IFS=';' read -ra entries <<< "$current"
      for entry in "${entries[@]}"; do
        [ -n "$entry" ] && ! in_list "$entry" "$CONSOLE_FOLDERS" && out+=("$entry")
      done
      IFS=';' read -ra wanted <<< "$HIDDEN"
      for entry in "${wanted[@]}"; do
        [ -n "$entry" ] && in_list "$entry" "$CONSOLE_FOLDERS" && out+=("$entry")
      done
      merged=$(IFS=';'; printf '%s' "${out[*]}")
      # Games can be on the second games card too. A folder with nothing in it has no games, so it does not count.
      other=$(other_games_root) && roots+=("$FS/$other")
      for root in "${roots[@]}"; do
        for f in $CONSOLE_FOLDERS; do
          [ -d "$root/$f" ] && [ -n "$(ls -A -- "$root/$f" 2>/dev/null)" ] || continue
          present=$((present + 1))
          in_list "$f" "${merged//;/ }" || visible=$((visible + 1))
        done
      done
      if [ "$present" -eq 0 ]; then
        CHOICE_NOTES+=("Consoles to hide: no console with games was found on the card, so the list is left as it is.")
      elif [ "$visible" -eq 0 ]; then
        CHOICE_NOTES+=("Consoles to hide: every console with games on the card would be hidden, so the list is left as it is.")
      else
        set_key consoles "$ES_SETTINGS" HiddenSystems es "<string name=\"HiddenSystems\" value=\"$merged\" />" ||
          CHOICE_NOTES+=("Consoles to hide could not be set in es_settings.cfg. The file is left as it was.")
      fi
    fi
  fi
  if [ -n "$SORT" ]; then
    if ! es_file_ok "$ES_SETTINGS" || [ -z "$(key_line "$ES_SETTINGS" SortSystems es)" ]; then
      CHOICE_NOTES+=("Sort order: SortSystems is not in es_settings.cfg, so it was not added. Set it in the menu instead.")
    else
      sort_new=$SORT
      [ "$SORT" = none ] && sort_new=""
      set_key consoles "$ES_SETTINGS" SortSystems es "<string name=\"SortSystems\" value=\"$sort_new\" />" ||
        CHOICE_NOTES+=("Sort order could not be set in es_settings.cfg. The file is left as it was.")
    fi
  fi
  write_choice_notes
  return 0
}

# ---- Per-console settings: RetroArch's per-core override files (rewind and screen shape) ----

# The cores this app may give per-console settings to. Each name is what RetroArch calls the core (the corename in its
# info file). Only these cores have their override files written.
OVERRIDE_CORES=("FCEUmm" "Snes9x" "Gambatte" "Genesis Plus GX")
# The screen-shape setting for each core, as "setting id:core". The ids are in data/handheld-settings.json.
SHAPE_CORES=("shape_nes:FCEUmm" "shape_snes:Snes9x" "shape_gb:Gambatte" "shape_md:Genesis Plus GX")
# The screen-effect setting for each core, as "setting id:core" (ids from data/handheld-settings.json, the "effect" list).
SHADER_CORES=("shader_nes:FCEUmm" "shader_snes:Snes9x" "shader_gb:Gambatte" "shader_md:Genesis Plus GX")

file_sha() { sha256sum -- "$1" 2>/dev/null | cut -d' ' -f1; }

# The folder RetroArch keeps its per-core override files in, for one retroarch.cfg. Its rgui_config_directory is used
# when it is an absolute path or ~/ path under /home/ark/.config/. Empty or "default" means RetroArch's own "config"
# folder next to retroarch.cfg. Prints nothing when the value is anything else.
override_config_dir() { # retroarch.cfg
  local cfg="$1" raw dir
  raw=$(sed -n 's/^rgui_config_directory[[:space:]]*=[[:space:]]*"\{0,1\}\([^"]*\)"\{0,1\}[[:space:]]*$/\1/p' "$cfg" | head -n 1)
  case "$raw" in
    ''|default) dir="${cfg%/*}/config" ;;
    "~"/*) dir="$FS/home/ark/${raw#"~"/}" ;;
    /*) dir="$FS$raw" ;;
    *) return 0 ;;
  esac
  case "$dir" in *..*|*//*|*/) return 0 ;; esac
  case "$dir" in "$FS/home/ark/.config/"?*) ;; *) return 0 ;; esac
  printf '%s\n' "$dir"
}

# True for a per-core override file this app may write: <folder>/<core>/<core>.cfg for one of the cores above.
is_override_file() {
  local core
  case "$1" in *..*) return 1 ;; "$FS"/home/ark/.config/*) ;; *) return 1 ;; esac
  for core in "${OVERRIDE_CORES[@]}"; do
    if [ "$(basename -- "$1")" = "$core.cfg" ] && [ "$(basename -- "${1%/*}")" = "$core" ]; then
      [ ! -L "$1" ] && [ ! -L "${1%/*}" ] && return 0
      return 1
    fi
  done
  return 1
}

# True for a folder under /home/ark/.config/ that this app may create for an override file (not a link).
is_override_dir() {
  case "$1" in *..*) return 1 ;; "$FS"/home/ark/.config/?*) ;; *) return 1 ;; esac
  [ ! -L "$1" ]
}

# The RetroArch keys for one screen shape, as "key=value" lines. "original" keeps the picture's own proportions (RetroArch's
# default, and it uses the aspect ratio set in retroarch.cfg). "fill" stretches the picture to the whole screen. "integer"
# scales in whole steps only. Keys: video_force_aspect and video_scale_integer (RetroArch configuration.c, and
# settings/settings_def_video_output_misc.h); stretch is !video_force_aspect (gfx/video_driver.c).
shape_pairs() { # original|fill|integer
  case "$1" in
    original) printf '%s\n' "video_force_aspect=true" "video_scale_integer=false" ;;
    fill) printf '%s\n' "video_force_aspect=false" "video_scale_integer=false" ;;
    integer) printf '%s\n' "video_force_aspect=true" "video_scale_integer=true" ;;
  esac
}

# Adds the app's lines to one override file. Each line is journaled before it is written, so an undo can take exactly it
# back. A key the person already set in the file is never changed: it is left as it is and reported.
override_add() { # group folder core file tag key=value...
  local group="$1" dir="$2" core="$3" f="$4" tag="$5" pair key val nl made tmp
  shift 5
  is_override_file "$f" || return 1
  is_override_dir "$dir" || return 1
  if [ ! -e "$f" ] && [ ! -L "$f" ]; then
    for made in "$dir" "$dir/$core"; do
      if [ ! -e "$made" ]; then
        mkdir -- "$made" || return 1
        journal mkdir "$group" "$made" - - - || return 1
      fi
    done
    [ -d "$dir/$core" ] && [ ! -L "$dir/$core" ] || return 1
    journal ovnew "$group" "$f" - - - || return 1
  elif [ ! -f "$f" ] || [ -L "$f" ]; then
    return 1
  fi
  for pair in "$@"; do
    key=${pair%%=*}; val=${pair#*=}
    if [ -f "$f" ] && grep -qE "^[[:space:]]*$key[[:space:]]*=" "$f"; then
      CHOICE_NOTES+=("$tag: $key is already set in $core's override file, so it is left as it is.")
      continue
    fi
    nl=-
    if [ -s "$f" ] && [ -n "$(tail -c 1 -- "$f")" ]; then nl=nl; fi
    journal ovkey "$group" "$f" "$key" "$val" "$nl" || return 1
    tmp="$f.rk3326-tmp"
    # Each step must work: a file that was only partly read must never take the place of the person's own.
    : > "$tmp" || return 1
    if [ -f "$f" ]; then cat -- "$f" > "$tmp" || { rm -f -- "$tmp"; return 1; }; fi
    if [ "$nl" = nl ]; then printf '\n' >> "$tmp" || { rm -f -- "$tmp"; return 1; }; fi
    printf '%s = "%s"\n' "$key" "$val" >> "$tmp" || { rm -f -- "$tmp"; return 1; }
    flush "$tmp"
    mv -f -- "$tmp" "$f" || { rm -f -- "$tmp"; return 1; }
  done
  return 0
}

# Sets the per-console settings for one core in one RetroArch folder, from what apply_core_overrides has taken back.
apply_core_override() { # tag folder core on buffer shader-folder
  local tag="$1" dir="$2" core="$3" on="$4" buf="$5" sdir="$6" group f entry sid choice rel
  local -a pairs=() shape=()
  group="ov:$tag:$core"; f="$dir/$core/$core.cfg"
  if [ -n "$on" ]; then
    pairs+=("rewind_enable=true")
    [ -n "$buf" ] && pairs+=("rewind_buffer_size=$buf")
  fi
  for entry in "${SHAPE_CORES[@]}"; do
    [ "${entry#*:}" = "$core" ] || continue
    sid=${entry%%:*}
    choice=${CHOICES[$sid]:-}
    case "$choice" in original|fill|integer) ;; *) continue ;; esac
    mapfile -t shape < <(shape_pairs "$choice")
    pairs+=("${shape[@]}")
  done
  for entry in "${SHADER_CORES[@]}"; do
    [ "${entry#*:}" = "$core" ] || continue
    sid=${entry%%:*}
    rel=${CHOICES[$sid]:-}
    [ -n "$rel" ] || continue
    # Only a preset that is on the handheld now is written. A missing one is reported, and nothing is written for it.
    if shader_file_ok "$sdir" "$rel"; then
      pairs+=("video_shader_enable=true" "video_shader=/home/ark/.config/$tag/shaders/$rel")
    else
      CHOICE_NOTES+=("The screen effect for $core in $tag is not on this handheld any more, so nothing was written for it.")
    fi
  done
  [ "${#pairs[@]}" -gt 0 ] || return 0
  override_add "$group" "$dir" "$core" "$f" "$tag" "${pairs[@]}" ||
    CHOICE_NOTES+=("$core could not be set in $tag. The file is left as it was.")
}

# Sets rewind and screen shape per console from the card's choices, in RetroArch's per-core override files, one set per
# RetroArch folder (32-bit and 64-bit). Rewind is never turned on in retroarch.cfg itself, and no global key is changed.
# Waits while RetroArch runs (apply_emulator_settings says so).
apply_core_overrides() {
  local cfg tag dir core on want buf bufnow any entry sdir
  if pgrep -x retroarch >/dev/null 2>&1 || pgrep -x retroarch32 >/dev/null 2>&1; then return 0; fi
  on=""; want=""; any=""
  [ "${CHOICES[rewind_cores]:-}" = true ] && on=true && any=1
  for entry in "${SHAPE_CORES[@]}"; do
    case "${CHOICES[${entry%%:*}]:-}" in original|fill|integer) any=1 ;; esac
  done
  for entry in "${SHADER_CORES[@]}"; do
    [ -n "${CHOICES[${entry%%:*}]:-}" ] && any=1
  done
  case "${CHOICES[rewind_buffer]:-}" in 10|20|50) want=${CHOICES[rewind_buffer]} ;; esac
  for cfg in "${RETROARCH_CFGS[@]}"; do
    buf=$want # each folder decides for itself whether the buffer can be set
    tag=${cfg%/retroarch.cfg}; tag=${tag##*/}
    if [ ! -f "$cfg" ] || [ -L "$cfg" ] || [ ! -r "$cfg" ]; then
      [ -n "$on" ] && CHOICE_NOTES+=("Rewind for $tag: its retroarch.cfg could not be read, so nothing was written.")
      continue
    fi
    if [ -n "$on" ] && grep -q '^rewind_enable[[:space:]]*=[[:space:]]*"\{0,1\}true' "$cfg"; then
      CHOICE_NOTES+=("Rewind is on for every system in $tag/retroarch.cfg. Turn Rewind off for all systems to keep it to older consoles.")
    fi
    if [ -n "$on" ] && [ -n "$buf" ]; then
      bufnow=$(sed -n 's/^rewind_buffer_size[[:space:]]*=[[:space:]]*"\{0,1\}\([0-9]*\)"\{0,1\}[[:space:]]*$/\1/p' "$cfg" | head -n 1)
      if [ -n "$bufnow" ] && [ "$bufnow" -gt 1000 ]; then
        CHOICE_NOTES+=("The rewind buffer in $tag/retroarch.cfg is $bufnow, more than 1000, so the buffer size was left alone.")
        buf=""
      fi
    fi
    sdir="${cfg%/retroarch.cfg}/shaders"
    dir=$(override_config_dir "$cfg")
    if [ -z "$dir" ]; then
      [ -n "$any" ] && CHOICE_NOTES+=("Per-console settings for $tag: the config folder in $tag/retroarch.cfg is not one this app accepts, so nothing was written.")
      continue
    fi
    # Everything this app wrote in this folder is taken back first, newest first, so the folders it made are removed too.
    # Then the file always ends up with exactly what the card asks for now. A key the person set is never touched.
    restore_matching "rewind:$tag:*" # written by the rewind-only version of this script; taken back once
    restore_matching "ov:$tag:*"
    for core in "${OVERRIDE_CORES[@]}"; do
      apply_core_override "$tag" "$dir" "$core" "$on" "$buf" "$sdir"
    done
  done
  write_choice_notes
  return 0
}

# ---- Button layouts (set in the app): RetroArch remap files, per console, per folder or per game ----

# The card's layouts: one line per layout, "scope<TAB>core<TAB>target<TAB>v0,...,v15" (see src/core/button-layouts.ts).
# Each file is config/remaps/<core>/<name>.rmp in every RetroArch folder: <core> for a console, the folder or the game
# name for the others. RetroArch reads the game file first, then the folder, then the core.
LAYOUT_CHOICE="$CARD/button-layouts.txt"
REMAP_NAMES=(b y select start up down left right a x l r l2 r2 l3 r3)

# A core name RetroArch uses (its corename), 1 to 41 characters: letters, digits, space, plus, underscore, dash.
layout_core_ok() {
  printf '%s' "$1" | grep -qE '^[A-Za-z0-9][A-Za-z0-9 +_-]{0,40}$'
}

# A folder or game name: starts with a letter or digit, no "..", at most 120 characters. No slash, no quote, no control.
layout_target_ok() {
  printf '%s' "$1" | grep -qE "^[A-Za-z0-9][A-Za-z0-9 ._()&'+-]{0,119}$" || return 1
  case "$1" in *..*) return 1 ;; esac
  return 0
}

# True for a remap file this app may write: <config>/remaps/<core>/<name>.rmp under /home/ark/.config/, not a link.
is_remap_file() {
  case "$1" in *..*) return 1 ;; "$FS"/home/ark/.config/*) ;; *) return 1 ;; esac
  [ "$(basename -- "${1%/*/*}")" = remaps ] || return 1
  case "$(basename -- "$1")" in *.rmp) ;; *) return 1 ;; esac
  layout_core_ok "$(basename -- "${1%/*}")" || return 1
  [ ! -L "$1" ] && [ ! -L "${1%/*}" ] && [ ! -L "${1%/*/*}" ]
}

# Writes one layout file for one RetroArch folder. A file that is already there is never replaced: it is reported and
# left alone. The journal line is written before the file, with its checksum, so undo removes it only while it is unchanged.
remap_write() { # config-dir core name group values
  local dir="$1" core="$2" name="$3" group="$4" values="$5" f made tmp sha i
  local -a vals=()
  f="$dir/remaps/$core/$name.rmp"
  IFS=, read -ra vals <<< "$values"
  if [ -e "$f" ] || [ -L "$f" ]; then
    CHOICE_NOTES+=("Button layout: $core already has a remap file for $name, so nothing was written for it. It is left as it is.")
    return 0
  fi
  is_remap_file "$f" || return 1
  is_override_dir "$dir" || return 1
  for made in "$dir" "$dir/remaps" "$dir/remaps/$core"; do
    if [ ! -e "$made" ]; then
      mkdir -- "$made" || return 1
      journal mkdir "$group" "$made" - - - || return 1
    fi
  done
  [ -d "$dir/remaps/$core" ] && [ ! -L "$dir/remaps/$core" ] || return 1
  tmp="$f.rk3326-tmp"
  : > "$tmp" || return 1
  for i in "${!REMAP_NAMES[@]}"; do
    printf 'input_player1_btn_%s = "%s"\n' "${REMAP_NAMES[$i]}" "${vals[$i]}" >> "$tmp" || { rm -f -- "$tmp"; return 1; }
  done
  flush "$tmp"
  sha=$(file_sha "$tmp")
  journal rmpnew "$group" "$f" - - "$sha" || { rm -f -- "$tmp"; return 1; }
  mv -f -- "$tmp" "$f" || { rm -f -- "$tmp"; return 1; }
  return 0
}

# Applies button-layouts.txt. A missing file takes back every layout the app wrote. A damaged file, a line that is not
# allowed, or a layout that leaves Select (the menu shortcut) or Start without a button changes nothing, and says why.
apply_button_layouts() {
  apply_button_layouts_card
  write_choice_notes
}

apply_button_layouts_card() {
  local line scope core target list cfg dir tag n name group
  local -a rows=() vals=()
  local -a seen=()
  if [ ! -e "$LAYOUT_CHOICE" ] && [ ! -L "$LAYOUT_CHOICE" ]; then
    restore_matching 'rmp:*'
    return 0
  fi
  if [ -L "$LAYOUT_CHOICE" ] || [ ! -f "$LAYOUT_CHOICE" ] || [ "$(wc -c < "$LAYOUT_CHOICE" | tr -d ' ')" -gt 8192 ]; then
    CHOICE_NOTES+=("Button layouts: button-layouts.txt is not a plain file this app reads, so nothing was changed.")
    return 0
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [ -n "$line" ] || continue
    IFS=$'\t' read -r scope core target list extra <<< "$line"
    if [ -n "$extra" ] || [ -z "$list" ]; then
      CHOICE_NOTES+=("Button layouts: a line in button-layouts.txt is not in the right form, so nothing was changed.")
      return 0
    fi
    case "$scope" in core) [ "$target" = - ] || { CHOICE_NOTES+=("Button layouts: a console layout must have - as its target, so nothing was changed."); return 0; } ;;
      folder|game) layout_target_ok "$target" || { CHOICE_NOTES+=("Button layouts: a name in button-layouts.txt is not allowed, so nothing was changed."); return 0; } ;;
      *) CHOICE_NOTES+=("Button layouts: a scope in button-layouts.txt is not known, so nothing was changed."); return 0 ;;
    esac
    layout_core_ok "$core" || { CHOICE_NOTES+=("Button layouts: a core name in button-layouts.txt is not allowed, so nothing was changed."); return 0; }
    IFS=, read -ra vals <<< "$list"
    [ "${#vals[@]}" -eq 16 ] || { CHOICE_NOTES+=("Button layouts: a layout in button-layouts.txt needs 16 buttons, so nothing was changed."); return 0; }
    n=0; seen=()
    for v in "${vals[@]}"; do
      case "$v" in -1) ;; ''|*[!0-9]*) n=-1; break ;; *) [ "$v" -le 15 ] || { n=-1; break; } ;; esac
      if [ "$v" != -1 ]; then
        case " ${seen[*]} " in *" $v "*) n=-1; break ;; esac
        seen+=("$v")
      fi
    done
    if [ "$n" = -1 ]; then
      CHOICE_NOTES+=("Button layouts: a layout in button-layouts.txt has a button number that is not allowed, so nothing was changed.")
      return 0
    fi
    if [ "${vals[2]}" = -1 ] || [ "${vals[3]}" = -1 ]; then
      CHOICE_NOTES+=("Button layouts: a layout leaves Select (the menu shortcut) or Start without a button, so nothing was changed.")
      return 0
    fi
    rows+=("$scope"$'\t'"$core"$'\t'"$target"$'\t'"$list")
  done < "$LAYOUT_CHOICE"
  # Everything the app wrote before is taken back, newest first, then the card's layouts are written.
  restore_matching 'rmp:*'
  for line in "${rows[@]}"; do
    IFS=$'\t' read -r scope core target list <<< "$line"
    if [ "$scope" = core ]; then name="$core"; else name="$target"; fi
    for cfg in "${RETROARCH_CFGS[@]}"; do
      tag=${cfg%/retroarch.cfg}; tag=${tag##*/}
      dir=$(override_config_dir "$cfg")
      if [ -z "$dir" ]; then
        CHOICE_NOTES+=("Button layout for $name in $tag: the config folder in $tag/retroarch.cfg is not one this app accepts, so nothing was written.")
        continue
      fi
      group="rmp:$tag:$scope:$core:$name"
      remap_write "$dir" "$core" "$name" "$group" "$list" ||
        CHOICE_NOTES+=("Button layout for $name in $tag could not be written. The file is left as it was.")
    done
  done
  return 0
}

# ---- Borders (set in the app): one PNG per console, copied to RetroArch's overlay folder, set in that console's override ----

# The consoles the card may list, and the file stem for each on the card and on the handheld (src/core/border.ts).
BORDER_LIST_FILE="$CARD/borders.txt"
border_slug_of() {
  case "$1" in
    FCEUmm) printf '%s\n' fceumm ;;
    Snes9x) printf '%s\n' snes9x ;;
    Gambatte) printf '%s\n' gambatte ;;
    "Genesis Plus GX") printf '%s\n' genesis_plus_gx ;;
    *) return 1 ;;
  esac
}

# The overlay .cfg the app writes. It must match src/core/border.ts (borderCfgText) exactly, or the card's copy is refused.
border_cfg_text() { # slug
  printf 'overlays = 1\noverlay0_overlay = "%s.png"\noverlay0_full_screen = true\noverlay0_descs = 0\n' "$1"
}

# A PNG of the size its list row names (width height), at most 2 MB, that is a plain file (the signature and the IHDR
# size are read here).
border_png_ok() { # file width height
  local size
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  size=$(wc -c < "$1" | tr -d ' ') || return 1
  [ "$size" -le 2097152 ] || return 1
  [ "$(head -c 8 -- "$1" | od -An -tx1 | tr -d ' \n')" = 89504e470d0a1a0a ] || return 1
  [ "$(od -An -tx1 -j16 -N8 -- "$1" | tr -d ' \n')" = "$(printf '%08x%08x' "$2" "$3")" ] || return 1
}

# One row of borders.txt: "Core<TAB>640x480<TAB>original". The screen must be one of the two the app knows, and the shape
# one of its three. Sets BORDER_CORE, BORDER_W and BORDER_H; fails for any other row (nothing is then copied).
border_row_ok() { # line
  local size shape extra
  BORDER_CORE= BORDER_W= BORDER_H=
  IFS=$'\t' read -r BORDER_CORE size shape extra <<< "$1" || return 1
  [ -n "$BORDER_CORE" ] && [ -n "$shape" ] && [ -z "$extra" ] || return 1
  case "$size" in 640x480) BORDER_W=640; BORDER_H=480 ;; 480x320) BORDER_W=480; BORDER_H=320 ;; *) return 1 ;; esac
  case "$shape" in original|fill|integer) ;; *) return 1 ;; esac
}

# The overlay folder for one RetroArch folder: <config>/overlay/rk3326-studio, under /home/ark/.config/, not a link.
border_dir() { # retroarch.cfg
  local base="${1%/retroarch.cfg}"
  case "$base" in "$FS"/home/ark/.config/?*) ;; *) return 1 ;; esac
  case "$base" in *..*) return 1 ;; esac
  [ ! -L "$base/overlay" ] && [ ! -L "$base/overlay/rk3326-studio" ] || return 1
  printf '%s\n' "$base/overlay/rk3326-studio"
}

# True for a file this app may copy into the overlay folder: <slug>.png or <slug>.cfg for one of the four consoles.
is_border_file() {
  local n
  case "$1" in *..*) return 1 ;; esac
  n=$(basename -- "$1")
  case "$n" in fceumm.png|fceumm.cfg|snes9x.png|snes9x.cfg|gambatte.png|gambatte.cfg|genesis_plus_gx.png|genesis_plus_gx.cfg) ;; *) return 1 ;; esac
  [ "$(basename -- "${1%/*}")" = rk3326-studio ] && [ "$(basename -- "${1%/*/*}")" = overlay ] || return 1
  case "${1%/*/*/*}" in "$FS"/home/ark/.config/?*) ;; *) return 1 ;; esac
  [ ! -L "$1" ] && [ ! -L "${1%/*}" ] && [ ! -L "${1%/*/*}" ]
}

# The overlay key the app sets: the .cfg in the handheld's own folder, named by the path RetroArch reads.
overlay_cfg_path_ok() {
  printf '%s' "$1" | grep -qE '^/home/ark/\.config/retroarch(32)?/overlay/rk3326-studio/(fceumm|snes9x|gambatte|genesis_plus_gx)\.cfg$'
}

# Copies one file from the card into the overlay folder and journals it first (with its checksum). A file already there
# is never replaced: it is reported and left alone.
border_copy() { # src dest group
  local src="$1" dest="$2" group="$3" tmp sha
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    CHOICE_NOTES+=("Border: $(basename -- "$dest") is already in the overlay folder, so the border was not copied. It is left as it is.")
    return 1
  fi
  is_border_file "$dest" || return 1
  tmp="$dest.rk3326-tmp"
  cp -- "$src" "$tmp" || { rm -f -- "$tmp"; return 1; }
  flush "$tmp"
  sha=$(file_sha "$tmp")
  journal bordnew "$group" "$dest" - - "$sha" || { rm -f -- "$tmp"; return 1; }
  mv -f -- "$tmp" "$dest" || { rm -f -- "$tmp"; return 1; }
}

# Applies borders.txt: every console listed gets its PNG and .cfg copied, and its override file gets the overlay keys.
# A missing list takes back every border the app set. A damaged list or file changes nothing and says why.
apply_borders() {
  local line core slug rel cfg dir tag made f
  local -a cores=()
  if [ ! -e "$BORDER_LIST_FILE" ] && [ ! -L "$BORDER_LIST_FILE" ]; then
    restore_matching 'border:*'
    return 0
  fi
  if [ -L "$BORDER_LIST_FILE" ] || [ ! -f "$BORDER_LIST_FILE" ] || [ "$(wc -c < "$BORDER_LIST_FILE" | tr -d ' ')" -gt 1024 ]; then
    CHOICE_NOTES+=("Borders: borders.txt is not a plain file this app reads, so nothing was changed.")
    apply_borders_card_done
    return 0
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [ -n "$line" ] || continue
    border_row_ok "$line" || { CHOICE_NOTES+=("Borders: a row in borders.txt is not one this app writes, so nothing was changed."); apply_borders_card_done; return 0; }
    core=$BORDER_CORE
    slug=$(border_slug_of "$core") || { CHOICE_NOTES+=("Borders: a console in borders.txt is not one this app takes, so nothing was changed."); apply_borders_card_done; return 0; }
    rel="$CARD/border-$slug.png"
    if ! border_png_ok "$rel" "$BORDER_W" "$BORDER_H" || [ -L "$CARD/border-$slug.cfg" ] || [ "$(cat -- "$CARD/border-$slug.cfg" 2>/dev/null)" != "$(border_cfg_text "$slug")" ]; then
      CHOICE_NOTES+=("Borders: the border for $core is damaged or not the size its row names, so nothing was changed.")
      apply_borders_card_done
      return 0
    fi
    cores+=("$core")
  done < "$BORDER_LIST_FILE"
  # Everything the app set before is taken back first; then the list is written again.
  restore_matching 'border:*'
  for core in "${cores[@]}"; do
    slug=$(border_slug_of "$core")
    for cfg in "${RETROARCH_CFGS[@]}"; do
      tag=${cfg%/retroarch.cfg}; tag=${tag##*/}
      dir=$(border_dir "$cfg") || { CHOICE_NOTES+=("Border for $core in $tag: the overlay folder is not one this app accepts, so nothing was written."); continue; }
      made=""
      for f in "${cfg%/retroarch.cfg}/overlay" "$dir"; do
        if [ ! -e "$f" ]; then
          mkdir -- "$f" || { made=x; break; }
          journal mkdir "border:$tag:$core" "$f" - - - || { made=x; break; }
        fi
      done
      [ -z "$made" ] || { CHOICE_NOTES+=("Border for $core in $tag could not be copied. The files are left as they were."); continue; }
      border_copy "$CARD/border-$slug.png" "$dir/$slug.png" "border:$tag:$core" || continue
      border_copy "$CARD/border-$slug.cfg" "$dir/$slug.cfg" "border:$tag:$core" || continue
      local_override_dir=$(override_config_dir "$cfg")
      if [ -z "$local_override_dir" ]; then
        CHOICE_NOTES+=("Border for $core in $tag: the config folder in $tag/retroarch.cfg is not one this app accepts, so nothing was set.")
        continue
      fi
      override_add "border:$tag:$core" "$local_override_dir" "$core" "$local_override_dir/$core/$core.cfg" "$tag" \
        "input_overlay_enable=true" "input_overlay=/home/ark/.config/$tag/overlay/rk3326-studio/$slug.cfg" ||
        CHOICE_NOTES+=("Border for $core could not be set in $tag. The file is left as it was.")
    done
  done
  apply_borders_card_done
  return 0
}

apply_borders_card_done() {
  write_choice_notes
}

# ---- Screen effects: the presets on this handheld, listed on the card for the desktop app ----

EFFECT_LIST="$CARD/screen-effects.txt"
EFFECT_LIMIT=300

# A preset name the app may use. The same rules as isEffectName in src/core/handheld-catalogue.ts: letters, digits, space,
# dot, dash and "/" only; no "..", no empty or dot-started part, at most three parts, a .glslp or .slangp name. Never run.
effect_name_ok() { # name
  local n="$1" part rest count=0 re='^[A-Za-z0-9][A-Za-z0-9 ._/-]*$'
  [ "${#n}" -le 120 ] && [[ "$n" =~ $re ]] || return 1
  case "$n" in *..*|*//*|*/) return 1 ;; esac
  case "$n" in *.glslp|*.slangp) ;; *) return 1 ;; esac
  rest="$n"
  while :; do
    part="${rest%%/*}"
    case "$part" in ''|.*|*" ") return 1 ;; esac
    count=$((count + 1))
    case "$rest" in */*) rest="${rest#*/}" ;; *) break ;; esac
  done
  [ "$count" -le 3 ]
}

# True when a preset is a plain file inside a shader folder, with no link on the way down. Only then is it written.
shader_file_ok() { # shader folder, preset name
  local dir="$1" rest="$2" part path="$1"
  [ -d "$dir" ] && [ ! -L "$dir" ] || return 1
  while :; do
    part="${rest%%/*}"
    path="$path/$part"
    [ ! -L "$path" ] || return 1
    case "$rest" in */*) rest="${rest#*/}" ;; *) break ;; esac
  done
  [ -f "$path" ] && [ ! -L "$path" ]
}

# The value RetroArch's video_shader line may hold: a preset in one of the two RetroArch shader folders on the handheld.
shader_device_path_ok() { # path
  local re='^/home/ark/\.config/retroarch(32)?/shaders/[A-Za-z0-9][A-Za-z0-9 ._/-]*\.(glslp|slangp)$'
  [[ "$1" =~ $re ]] || return 1
  case "$1" in *..*|*//*) return 1 ;; esac
  effect_name_ok "${1#/home/ark/.config/*/shaders/}"
}

# Writes screen-effects.txt on the card: one line per preset in RetroArch's shader folders (64-bit and 32-bit), lightest
# first. Each line holds the name, the pass count the preset itself lists ("?" when it does not say) and which folders
# hold it. Names only: nothing is run or edited. A name the app cannot use is left out and counted in skipped=. Plain
# links and folders are not followed, the search is limited to three levels and five seconds, and the list to EFFECT_LIMIT names. Written
# whole, through a temporary file. Nothing here can stop the start: a failure only means no new list.
write_effect_list() {
  local cfg dir tag b path rel passes p k n skipped=0 tmp
  local -A seen=() pass=() build=()
  [ -d "$CARD" ] && [ ! -L "$CARD" ] || return 0
  for cfg in "${RETROARCH_CFGS[@]}"; do
    dir="${cfg%/retroarch.cfg}/shaders"
    tag=${cfg%/retroarch.cfg}; tag=${tag##*/}
    case "$tag" in retroarch) b=64 ;; retroarch32) b=32 ;; *) continue ;; esac
    [ -d "$dir" ] && [ ! -L "$dir" ] || continue
    n=$((n + 1))
    while IFS= read -r path; do
      rel=${path#"$dir/"}
      if ! effect_name_ok "$rel"; then skipped=$((skipped + 1)); continue; fi
      if [ -z "${seen[$rel]+x}" ]; then
        if [ "${#seen[@]}" -ge "$EFFECT_LIMIT" ]; then skipped=$((skipped + 1)); continue; fi
        seen[$rel]=1
        passes=$(head -c 65536 -- "$path" 2>/dev/null | sed -n 's/^[[:space:]]*shaders[[:space:]]*=[[:space:]]*"\{0,1\}\([0-9]\{1,4\}\)"\{0,1\}[[:space:]]*$/\1/p' | head -n 1)
        pass[$rel]=${passes:-?}
        build[$rel]=$b
      else
        case " ${build[$rel]} " in *" $b "*) ;; *) build[$rel]="${build[$rel]} $b" ;; esac
      fi
    done < <(timeout 5 find -P "$dir" -maxdepth 3 -type f \( -name '*.glslp' -o -name '*.slangp' \) 2>/dev/null)
  done
  tmp="$EFFECT_LIST.rk3326-tmp"
  {
    printf '%s\n' "# RetroMaxxed: screen effects found on this handheld at this start. Names only, written by the handheld."
    printf '%s\n' "format=1" "folders=${n:-0}"
    for rel in "${!seen[@]}"; do
      p=${pass[$rel]}; k=9999
      if [ "$p" != '?' ]; then k=$(printf '%04d' "$((10#$p))"); fi
      printf '%s\t%s\t%s\t%s\n' "$k" "$rel" "$p" "${build[$rel]}"
    done | sort | while IFS=$'\t' read -r k rel p b; do printf 'effect=%s|%s|%s\n' "$rel" "$p" "$b"; done
    printf '%s\n' "skipped=$skipped"
  } > "$tmp" 2>/dev/null || { rm -f -- "$tmp"; return 0; }
  flush "$tmp"
  mv -f -- "$tmp" "$EFFECT_LIST" 2>/dev/null || rm -f -- "$tmp"
  return 0
}

# ---- Screensaver and RetroArch ----

apply_screensaver() { # theme name in use
  set_key screensaver "$ES_SETTINGS" ScreenSaverBehavior es '<string name="ScreenSaverBehavior" value="slideshow" />'
  set_key screensaver "$ES_SETTINGS" SlideshowScreenSaverCustomImageSource es '<bool name="SlideshowScreenSaverCustomImageSource" value="true" />'
  set_key screensaver "$ES_SETTINGS" SlideshowScreenSaverImageDir es "<string name=\"SlideshowScreenSaverImageDir\" value=\"$ROMS_ROOT/rk3326-studio/backgrounds\" />"
}

apply_record() {
  local f
  for f in "${RETROARCH_CFGS[@]}"; do
    set_key retroarch "$f" log_to_file ra 'log_to_file = "true"'
    set_key retroarch "$f" log_dir ra "log_dir = \"$LOG_DIR\""
    set_key retroarch "$f" log_verbosity ra 'log_verbosity = "true"'
  done
}

# ---- Collections: the lists the app wrote, shown in the menu as custom collections ----
# The app writes one list per collection in rk3326-studio/collections/<name>.list: "format=1", "name=<name>", an
# optional "tag=" line, then card-relative paths (snes/Game.sfc). This writes the menu's own file, custom-<name>.cfg,
# in the menu's collections folder, one full handheld path per line (/roms/... or /roms2/...), and adds the name to
# CollectionSystemsCustom in es_settings.cfg. Only what this code made is ever changed: each file and each name is in
# the journal, with the hash of the file as written. The menu's format: EmulationStation-fcamod, CollectionSystemManager.cpp.
COLLECTIONS_CARD="$CARD/collections"
COLLECTION_NOTES="$CARD/collections-notes.txt"
ES_COLLECTIONS="$FS/home/ark/.emulationstation/collections"
COLLECTION_MAX_LISTS=50
COLLECTION_MAX_BYTES=524288
COLLECTION_MAX_GAMES=5000
# Names the menu uses for its own collections. A list may not take one of them, ignoring capitals.
COLLECTION_RESERVED=(all recent favorites 2players 4players neverplayed arcade collections zcps1 zcps2 zcps3 zcave
  zneogeo zsega zirem zmidway zcapcom ztecmo zsnk znamco ztaito zkonami zjaleco zatari znintendo zsammy zacclaim
  zpsiko zkaneko zcoleco zatlus zbanpresto)
COLLECTION_NOTE_LINES=()
LIST_NAME=""
LIST_RELS=()
GAME_PATH=""

# A name the menu accepts: short, no path parts, no commas (its list is comma-separated), no control characters, and
# not one of the menu's own names. The app checks the same things; the card's copy is checked again here.
collection_name_ok() {
  local n="$1" low r
  [ -n "$n" ] && [ "${#n}" -le 160 ] || return 1
  case "$n" in .*|*/*|*,*|*..*|*'"'*|*'<'*|*'>'*) return 1 ;; esac
  printf '%s' "$n" | LC_ALL=C grep -q '[[:cntrl:]]' && return 1
  low=${n,,}
  for r in "${COLLECTION_RESERVED[@]}"; do [ "$low" = "$r" ] && return 1; done
  return 0
}

# The SHA-256 of a plain file, as text. Prints nothing when the file is not there or sha256sum is missing.
collection_hash() {
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  sha256sum -- "$1" 2>/dev/null | awk 'NR == 1 { print $1 }'
}

# Reads a list the app wrote into LIST_NAME and LIST_RELS. Returns 1 when it is damaged, has no format line, or is too big.
read_collection_list() { # file
  local f="$1" line n=0 format=0
  LIST_NAME=""
  LIST_RELS=()
  [ -f "$f" ] && [ ! -L "$f" ] || return 1
  [ "$(wc -c < "$f" | tr -d ' ')" -le "$COLLECTION_MAX_BYTES" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    case "$line" in
      ''|'#'*) ;;
      format=*) [ "$line" = format=1 ] || return 1; format=1 ;;
      name=*) [ -z "$LIST_NAME" ] && LIST_NAME=${line#name=} ;;
      tag=*) ;;
      *) n=$((n + 1)); [ "$n" -le "$COLLECTION_MAX_GAMES" ] || return 1; LIST_RELS+=("$line") ;;
    esac
  done < "$f"
  [ "$format" = 1 ] && [ -n "$LIST_NAME" ]
}

# Sets GAME_PATH to the device path of a card-relative game path: the home folder first, then the other games folder.
# Returns 1 when the game is on neither, or the path is not a plain one. Only plain files in plain console folders count.
collection_game_path() { # rel other
  local rel="$1" other="$2" root base top
  GAME_PATH=""
  case "$rel" in ''|/*|*\\*|*:*|*$'\r'*) return 1 ;; esac
  case "/$rel/" in */../*|*/./*|*//*) return 1 ;; esac
  case "$rel" in */*) ;; *) return 1 ;; esac
  top=${rel%%/*}
  for root in "$HOME_NAME" "$other"; do
    [ -n "$root" ] || continue
    base="$FS/$root"
    [ -d "$base/$top" ] && [ ! -L "$base/$top" ] || continue
    if [ -f "$base/$rel" ] && [ ! -L "$base/$rel" ]; then
      GAME_PATH="/$root/$rel"
      return 0
    fi
  done
  return 1
}

# Adds the name to CollectionSystemsCustom ("add") or takes it out ("remove"). Only that one item of the comma list
# changes; the other names keep their order and text. With "drop", a line that becomes empty is removed (used only
# when this code wrote the line). The file is swapped in whole, keeping its owner and permissions.
edit_custom_list() { # add|remove name drop|keep
  local tmp="$ES_SETTINGS.rk3326-tmp"
  cp -p -- "$ES_SETTINGS" "$tmp" || return 1
  CL_MODE="$1" CL_NAME="$2" CL_DROP="$3" awk '
    BEGIN { mode = ENVIRON["CL_MODE"]; name = ENVIRON["CL_NAME"]; drop = (ENVIRON["CL_DROP"] == "drop"); done = 0 }
    {
      if (done || index($0, "name=\"CollectionSystemsCustom\"") == 0) { print; next }
      done = 1
      s = index($0, "value=\"")
      if (s == 0) { print; next }
      pre = substr($0, 1, s + 6)
      rest = substr($0, s + 7)
      e = index(rest, "\"")
      if (e == 0) { print; next }
      val = substr(rest, 1, e - 1)
      post = substr(rest, e)
      n = split(val, items, ",")
      if (n == 1 && items[1] == "") n = 0
      found = 0; kept = 0; out = ""
      for (i = 1; i <= n; i++) {
        if (items[i] == name) { found = 1; continue }
        out = (kept ? out "," : "") items[i]
        kept++
      }
      if (mode == "add") {
        if (found) { print; next }
        print pre (n == 0 ? name : val "," name) post
        next
      }
      if (!found) { print; next }
      if (out == "" && drop) next
      print pre out post
    }
    END {
      if (!done && mode == "add") print "<string name=\"CollectionSystemsCustom\" value=\"" name "\" />"
    }' "$ES_SETTINGS" > "$tmp" && flush "$tmp" && mv -f -- "$tmp" "$ES_SETTINGS" || { rm -f -- "$tmp"; return 1; }
}

# True when CollectionSystemsCustom lists the name. Exit status only; a missing or unreadable file is "no".
custom_list_has() { # name
  [ -f "$ES_SETTINGS" ] || return 1
  CL_NAME="$1" awk '
    BEGIN { found = 0; done = 0 }
    !done && index($0, "name=\"CollectionSystemsCustom\"") > 0 {
      done = 1
      s = index($0, "value=\""); if (s == 0) next
      rest = substr($0, s + 7); e = index(rest, "\""); if (e == 0) next
      n = split(substr(rest, 1, e - 1), items, ",")
      for (i = 1; i <= n; i++) if (items[i] == ENVIRON["CL_NAME"]) found = 1
    }
    END { exit (found ? 0 : 1) }' "$ES_SETTINGS"
}

# Whether the menu's settings file already has a CollectionSystemsCustom line (exit status only).
custom_list_line_exists() {
  [ -f "$ES_SETTINGS" ] && grep -q 'name="CollectionSystemsCustom"' "$ES_SETTINGS"
}

# Removes journal lines: kind, then the path ($3) and, when given, the second field ($4). Only the journal changes.
journal_drop() { # kind path [second]
  local tmp="$MANIFEST.tmp"
  [ -r "$MANIFEST" ] || return 0
  JK="$1" JA="$2" JB="${3:-}" awk -F'\t' '
    BEGIN { OFS = "\t" }
    !($1 == ENVIRON["JK"] && $2 == "collections" && $3 == ENVIRON["JA"] && (ENVIRON["JB"] == "" || $4 == ENVIRON["JB"])) { print }
  ' "$MANIFEST" > "$tmp" && mv -f -- "$tmp" "$MANIFEST" || rm -f -- "$tmp"
}

# The journal's entry for a collection file we made: "hash<TAB>root", where root is the games folder the list came from.
# Prints nothing when the journal has no such file.
journal_cfile_entry() { # cfg
  [ -r "$MANIFEST" ] || return 0
  JA="$1" awk -F'\t' '$1 == "cfile" && $2 == "collections" && $3 == ENVIRON["JA"] { h = $4; r = $5; f = 1 } END { if (f) printf "%s\t%s\n", h, r }' "$MANIFEST"
}

# The journal's "created" or "existed" for the name, or nothing when this code never listed it.
journal_clist_mode() { # name
  [ -r "$MANIFEST" ] || return 0
  JB="$1" awk -F'\t' '$1 == "clist" && $2 == "collections" && $4 == ENVIRON["JB"] { m = $5 } END { if (m != "") print m }' "$MANIFEST"
}

# Writes one collection file as text: a temporary name, a sync, then a rename over the file.
write_collection_file() { # tmp cfg text
  { printf '%s' "$3" > "$1" && flush "$1" && chown --reference="$ES_SETTINGS" -- "$1" 2>/dev/null; } || { rm -f -- "$1"; return 1; }
  mv -f -- "$1" "$2" || { rm -f -- "$1"; return 1; }
}

# Takes a collection we made out of the menu, because its list is gone from the card. A file the owner has changed is
# kept, and the journal stops tracking it. Only the name in the menu's list is taken out.
retire_collection() { # cfg hash
  local cfg="$1" hash="$2" name mode=keep owned=0
  name=${cfg##*/custom-}
  name=${name%.cfg}
  if [ -f "$cfg" ] && [ ! -L "$cfg" ]; then
    if [ "$(collection_hash "$cfg")" = "$hash" ]; then
      rm -f -- "$cfg" || return 1
      owned=1
    else
      COLLECTION_NOTE_LINES+=("$name: the file was changed on the handheld, so it is kept as it is.")
    fi
  elif [ -e "$cfg" ] || [ -L "$cfg" ]; then
    COLLECTION_NOTE_LINES+=("$name: the file is not a plain file, so it is kept as it is.")
  else
    owned=1
  fi
  # The name leaves the menu's list only when the file was ours (or is already gone). Otherwise the owner's file stays enabled.
  if [ "$owned" = 1 ] && custom_list_has "$name"; then
    [ "$(journal_clist_mode "$name")" = created ] && mode=drop
    edit_custom_list remove "$name" "$mode" || return 1
  fi
  journal_drop clist "$ES_SETTINGS" "$name"
  journal_drop cfile "$cfg"
  return 0
}

# A games folder other than the home one can be missing at a start (its card is out). Its lists are then not read,
# and nothing that came from it is taken away. The home folder is always there while this runs.
collection_root_ready() { # root
  [ "$1" = "$HOME_NAME" ] && return 0
  games_card_ok "$FS/$1"
}

# Makes the collections the app asked for, and takes away the ones it no longer asks for. Runs at every start, changes
# only what is different, and writes its notes to a file only when they change. Nothing here waits.
# Lists are read from the home games folder first, then from the other one. A name on both: the home one is used.
apply_collections() {
  local root dir f base name lower rel text left count=0 cfg tmp hash_old hash_new entry root_old line a b c
  local other="" n
  local -A want=() text_of=() left_of=() seen=() seen_root=() there=() source_of=() kept_old=()
  local -a old=() wanted_names=()
  COLLECTION_NOTE_LINES=()
  command -v sha256sum >/dev/null 2>&1 || return 0
  other=$(other_games_root) || other=""

  # 1. What the app asked for, on each games folder. Reading only; nothing is changed yet.
  for root in "$HOME_NAME" "$other"; do
    [ -n "$root" ] || continue
    [ -d "$FS/$root/rk3326-studio" ] && [ ! -L "$FS/$root/rk3326-studio" ] || continue
    dir="$FS/$root/rk3326-studio/collections"
    [ -d "$dir" ] && [ ! -L "$dir" ] || continue
    for f in "$dir"/*.list; do
      [ -f "$f" ] && [ ! -L "$f" ] || continue
      count=$((count + 1))
      if [ "$count" -gt "$COLLECTION_MAX_LISTS" ]; then
        COLLECTION_NOTE_LINES+=("More than $COLLECTION_MAX_LISTS lists: the rest were skipped.")
        break 2
      fi
      base=$(basename -- "$f" .list)
      there[$base]=1
      if ! read_collection_list "$f"; then
        COLLECTION_NOTE_LINES+=("A list file could not be read (damaged or too big), so it was skipped.")
        continue
      fi
      name=$LIST_NAME
      if [ "$name" != "$base" ] || ! collection_name_ok "$name"; then
        COLLECTION_NOTE_LINES+=("A list whose name the handheld does not accept was skipped.")
        continue
      fi
      lower=${name,,}
      if [ -n "${seen[$lower]:-}" ]; then
        if [ "${seen_root[$lower]}" = "$root" ]; then
          COLLECTION_NOTE_LINES+=("$name: another list has the same name ignoring capitals, so this one was skipped.")
        else
          COLLECTION_NOTE_LINES+=("$name: the same list is on both games folders. The copy on the second one is not used.")
        fi
        continue
      fi
      seen[$lower]=1
      seen_root[$lower]=$root
      text=""; left=0
      for rel in "${LIST_RELS[@]}"; do
        if collection_game_path "$rel" "$other"; then text+="$GAME_PATH"$'\n'; else left=$((left + 1)); fi
      done
      want[$name]=1
      text_of[$name]=$text
      left_of[$name]=$left
      source_of[$name]=$root
    done
  done

  # The menu's settings and the journal decide what may be touched.
  mapfile -t old < <(awk -F'\t' '$1 == "cfile" && $2 == "collections" { print $3 "\t" $4 "\t" $5 }' "$MANIFEST" 2>/dev/null)
  if [ "${#want[@]}" -eq 0 ] && [ "${#old[@]}" -eq 0 ]; then
    write_collection_notes
    return 0
  fi
  if ! es_file_ok "$ES_SETTINGS"; then
    COLLECTION_NOTE_LINES+=("The menu's settings file can't be read, so no collection was changed.")
    write_collection_notes
    return 0
  fi

  # 2. Takes away a collection only when its list is gone from the games folder it came from, and that folder is there.
  for line in "${old[@]}"; do
    IFS=$'\t' read -r a b c <<< "$line"
    name=${a##*/custom-}
    name=${name%.cfg}
    [ -n "${want[$name]:-}" ] && continue
    [ -n "${there[$name]:-}" ] && continue
    collection_root_ready "${c:-$HOME_NAME}" || continue
    retire_collection "$a" "$b" || COLLECTION_NOTE_LINES+=("$name: could not be taken off the handheld; it will be tried again at the next start.")
  done

  # 3. Writes or updates the collections the app asked for, in name order. The journal is written before the file, so
  # a file that is written is always on the record; if the write fails, the record goes back to what it was.
  wanted_names=()
  if [ "${#want[@]}" -gt 0 ]; then mapfile -t wanted_names < <(printf '%s\n' "${!want[@]}" | LC_ALL=C sort); fi
  if [ "${#wanted_names[@]}" -gt 0 ] && [ ! -d "$ES_COLLECTIONS" ]; then
    journal mkdir collections "$ES_COLLECTIONS" || return 0
    mkdir -p -- "$ES_COLLECTIONS" || return 0
  fi
  for name in "${wanted_names[@]}"; do
    cfg="$ES_COLLECTIONS/custom-$name.cfg"
    tmp="$ES_COLLECTIONS/.custom-$name.rk3326-tmp"
    entry=$(journal_cfile_entry "$cfg")
    hash_old=${entry%%$'\t'*}
    root_old=${entry#*$'\t'}
    [ -n "$entry" ] || root_old=""
    hash_new=$(printf '%s' "${text_of[$name]}" | sha256sum | awk 'NR == 1 { print $1 }')
    if [ -n "$hash_old" ]; then
      if [ -f "$cfg" ] && [ ! -L "$cfg" ] && [ "$(collection_hash "$cfg")" != "$hash_old" ]; then
        COLLECTION_NOTE_LINES+=("$name: the file was changed on the handheld, so it is kept as it is.")
        continue
      fi
    elif [ -e "$cfg" ] || [ -L "$cfg" ]; then
      COLLECTION_NOTE_LINES+=("$name: a collection with this name already exists and was not made here, so this list was skipped.")
      continue
    fi
    if [ -z "${text_of[$name]}" ] && [ -n "$hash_old" ] && [ -f "$cfg" ]; then
      kept_old[$name]=1
      continue
    fi
    if [ "$hash_new" != "$hash_old" ] || [ ! -f "$cfg" ]; then
      [ -n "$hash_old" ] && journal_drop cfile "$cfg"
      journal cfile collections "$cfg" "$hash_new" "${source_of[$name]}"
      if ! write_collection_file "$tmp" "$cfg" "${text_of[$name]}"; then
        journal_drop cfile "$cfg"
        [ -n "$hash_old" ] && journal cfile collections "$cfg" "$hash_old" "$root_old"
        COLLECTION_NOTE_LINES+=("$name: could not be written, so it was not changed.")
        continue
      fi
    elif [ "$root_old" != "${source_of[$name]}" ]; then
      journal_drop cfile "$cfg"
      journal cfile collections "$cfg" "$hash_old" "${source_of[$name]}"
    fi
    if [ -z "$hash_old" ] && ! custom_list_has "$name"; then
      if custom_list_line_exists; then c=existed; else c=created; fi
      journal clist collections "$ES_SETTINGS" "$name" "$c"
      edit_custom_list add "$name" keep || COLLECTION_NOTE_LINES+=("$name: could not be turned on in the menu's settings.")
    fi
  done

  # 4. Notes, in name order. Left-out games are counted, never named.
  for name in "${wanted_names[@]}"; do
    left=${left_of[$name]}
    [ "$left" -gt 0 ] && COLLECTION_NOTE_LINES+=("$name: $left game(s) are not on the card, so they are left out.")
    if [ -n "${kept_old[$name]:-}" ]; then
      COLLECTION_NOTE_LINES+=("$name: none of its games are on the card now, so the menu file is kept as it was.")
    elif [ -z "${text_of[$name]}" ]; then
      COLLECTION_NOTE_LINES+=("$name: none of its games are on the card, so the menu shows nothing for it.")
    fi
  done
  write_collection_notes
  return 0
}

# Writes the notes for the card, only when they differ from the file already there.
write_collection_notes() {
  local tmp="$CARD/.collections-notes.tmp" n
  if [ "${#COLLECTION_NOTE_LINES[@]}" -eq 0 ]; then
    [ -f "$COLLECTION_NOTES" ] && [ ! -L "$COLLECTION_NOTES" ] && rm -f -- "$COLLECTION_NOTES"
    return 0
  fi
  mkdir -p -- "$CARD" 2>/dev/null || return 0
  { for n in "${COLLECTION_NOTE_LINES[@]}"; do printf '%s\n' "$n"; done; } > "$tmp" || { rm -f -- "$tmp"; return 0; }
  if [ -f "$COLLECTION_NOTES" ] && cmp -s -- "$tmp" "$COLLECTION_NOTES"; then rm -f -- "$tmp"; return 0; fi
  mv -f -- "$tmp" "$COLLECTION_NOTES" || rm -f -- "$tmp"
}

# ---- Wi-Fi check: does this handheld have Wi-Fi? Read-only: it looks at /sys and loads no driver, switches nothing on.
# The system's own Wi-Fi menu is shown on every handheld, so the desktop app cannot tell from the card alone. This writes
# one word, the time of this start, and the model name to rk3326-studio/wifi-check.txt. The desktop app reads it.
# Wireless devices: /sys/class/net/<name>/wireless or /sys/class/net/<name>/phy80211 (what the kernel's own tools use).
# A device whose real path (readlink -f) runs through a USB bus is an adapter; any other one is built in.
# It runs in the "after" stage, once the menu is up, so it cannot hold up the start, and its time is later than the status
# file's. Drivers and USB adapters can appear late, so "none" is only said after looking again for some seconds.
# (Not in the background of the "before" stage: systemd ends everything a oneshot unit leaves running.)
WIFI_CHECK="$CARD/wifi-check.txt"
WIFI_LOOKS=6

probe_wifi() {
  local sys="$FS/sys/class/net" n real state="unknown" model tmp="$WIFI_CHECK.tmp" found_builtin=0 found_usb=0 look
  model=$(tr -cd 'A-Za-z0-9 ._()-' < "$FS/sys/firmware/devicetree/base/model" 2>/dev/null | head -c 80)
  if [ -d "$sys" ] && [ -r "$sys" ]; then
    for look in $(seq 1 "$WIFI_LOOKS"); do
    [ "$look" = 1 ] || sleep 2
    for n in "$sys"/*; do
      [ -e "$n/wireless" ] || [ -e "$n/phy80211" ] || continue
      real=$(readlink -f -- "$n/device" 2>/dev/null)
      case "$real" in
        */usb[0-9]*|*/usb/*) found_usb=1 ;;
        *) found_builtin=1 ;;
      esac
    done
    [ "$found_builtin$found_usb" = 00 ] || break
    done
    if [ "$found_builtin" = 1 ]; then state=built-in
    elif [ "$found_usb" = 1 ]; then state=adapter
    else state=none
    fi
  fi
  mkdir -p -- "$CARD" 2>/dev/null || return 0
  printf 'format=1\nstate=%s\ntime=%s\nmodel=%s\n' "$state" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$model" > "$tmp" \
    && mv -f -- "$tmp" "$WIFI_CHECK" || rm -f -- "$tmp"
}

# ---- Emulators for "Play together" (issue #128): RetroArch and the netplay cores, by size and SHA-256 ----
# Written at each start, after the Wi-Fi check, and by Facts for the project. Read only on the handheld: it looks at
# the program and core files, and writes one plain text file, rk3326-studio/state/emulators.txt. A file is hashed again
# only when its size or time changed (the cache is state/emulators-cache.txt). The version is asked for with a 2-second
# limit, and "-" when the program does not say one. Paths are never written: only names, sizes, hashes and versions.
EMU_FILE="$STATE/emulators.txt"
EMU_CACHE="$STATE/emulators-cache.txt"
EMU_PROGRAM="$FS/opt/retroarch/bin/retroarch"
EMU_CORE_DIR="$FS/home/ark/.config/retroarch/cores"
# The cores the netplay check compares. dArkOS's netplay.sh takes the core from the menu, so this list is a choice
# (see docs/maintainers/netplay-findings.md), to be checked on a handheld.
EMU_CORES="gpsp mgba snes9x picodrive fceumm gambatte genesis_plus_gx pcsx_rearmed"

# One line: name kind state size sha256 version. $3 is "found", "missing" or "unreadable". The hash comes from the cache when
# the size and time match; a new cache line is written to the temporary cache file $EMU_CACHE.tmp.
emu_info() { # name kind file
  local name="$1" kind="$2" f="$3" size mtime sha="-" ver="-" cached
  if [ ! -e "$f" ] && [ ! -L "$f" ]; then echo "$name $kind missing 0 - -"; return 0; fi
  if [ -L "$f" ] || [ ! -f "$f" ]; then echo "$name $kind unreadable 0 - -"; return 0; fi
  size=$(stat -c %s -- "$f" 2>/dev/null); mtime=$(stat -c %Y -- "$f" 2>/dev/null)
  case "$size$mtime" in ''|*[!0-9]*) echo "$name $kind unreadable 0 - -"; return 0 ;; esac
  cached=$(awk -v n="$name" -v s="$size" -v m="$mtime" '$1 == n && $2 == s && $3 == m { print $4; exit }' "$EMU_CACHE" 2>/dev/null)
  if [ -n "$cached" ] && [ "${#cached}" = 64 ]; then
    sha="$cached"
  else
    sha=$(sha256sum -- "$f" 2>/dev/null | cut -c 1-64)
    case "$sha" in ????????????????????????????????????????????????????????????????) ;; *) echo "$name $kind unreadable 0 - -"; return 0 ;; esac
  fi
  printf '%s %s %s %s\n' "$name" "$size" "$mtime" "$sha" >> "$EMU_CACHE.tmp" 2>/dev/null
  if [ "$kind" = program ] && command -v timeout >/dev/null 2>&1; then
    ver=$(timeout -s KILL 2 "$f" --version 2>/dev/null | head -n 1 | tr -cd 'A-Za-z0-9 ._+-' | cut -c 1-40)
    ver="${ver:--}"
  fi
  echo "$name $kind found $size $sha $ver"
}

probe_emulators() {
  local tmp="$EMU_FILE.tmp" c
  mkdir -p -- "$STATE" 2>/dev/null || return 0
  : > "$EMU_CACHE.tmp" 2>/dev/null || return 0
  {
    printf 'format=1\ntime=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    emu_info retroarch program "$EMU_PROGRAM"
    for c in $EMU_CORES; do emu_info "$c" core "$EMU_CORE_DIR/${c}_libretro.so"; done
  } > "$tmp" 2>/dev/null && mv -f -- "$tmp" "$EMU_FILE" || rm -f -- "$tmp"
  mv -f -- "$EMU_CACHE.tmp" "$EMU_CACHE" 2>/dev/null || rm -f -- "$EMU_CACHE.tmp"
  return 0
}

# ---- Status for the app ----

# The system's own name: the title line of the plymouth theme file, when it is a plain file with a title that
# needs no cleaning. Prints nothing otherwise (a link, a damaged or missing file, a title with odd characters).
plymouth_title() {
  local f="$FS/usr/share/plymouth/themes/text.plymouth" raw clean
  [ -f "$f" ] && [ ! -L "$f" ] || return 0
  raw=$(grep -m 1 '^title=' "$f" 2>/dev/null | cut -c 7-)
  clean=$(printf '%s' "$raw" | tr -cd 'A-Za-z0-9 ._()-' | head -c 80)
  [ -n "$clean" ] && [ "$clean" = "$raw" ] && printf '%s' "$clean"
  return 0
}

# The RetroArch autosave interval (in-game saves written to the card, in seconds; 0 is off), as digits, when both
# retroarch.cfg files say the same. Prints nothing when they differ, when one is missing, or when a value is not digits.
autosave_reading() {
  local cfg v first="" n=0
  for cfg in "${RETROARCH_CFGS[@]}"; do
    v=$(sed -n 's/^autosave_interval *= *"\([0-9]\{1,6\}\)"[[:space:]]*$/\1/p' "$cfg" 2>/dev/null | head -n 1)
    [ -n "$v" ] || return 0
    if [ -z "$first" ]; then first=$v; elif [ "$v" != "$first" ]; then return 0; fi
    n=$((n + 1))
  done
  [ "$n" -gt 0 ] && printf '%s' "$first"
  return 0
}

write_status() { # theme
  local base system title screen time auto auto_line="" tmp="$CARD/helper.json.tmp"
  # PRETTY_NAME says what the system is based on (Debian, Ubuntu). The name is the title in the plymouth theme file.
  base=$(sed -n 's/^PRETTY_NAME="\(.*\)"$/\1/p' "$FS/etc/os-release" 2>/dev/null | tr -cd 'A-Za-z0-9 ._()-' | head -c 80)
  system="$base"
  title=$(plymouth_title)
  [ -n "$title" ] && system="$title"
  screen=$({ tr -cd '0-9,' < "$FS/sys/class/graphics/fb0/virtual_size"; } 2>/dev/null | head -c 20)
  time=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  auto=$(autosave_reading)
  [ -n "$auto" ] && auto_line=$'  "autosave": '"$auto"$',\n'
  printf '{\n  "format": 1,\n  "version": "%s",\n  "system": "%s",\n  "base": "%s",\n  "screen": "%s",\n  "theme": "%s",\n  "backgrounds": "%s",\n  "screensaver": %s,\n  "recordGames": %s,\n%s  "time": "%s"\n}\n' \
    "$HELPER_VERSION" "$system" "$base" "$screen" "${1:-}" "$BACKGROUNDS" "$([ "$SCREENSAVER" = 1 ] && echo true || echo false)" \
    "$([ "$RECORD" = 1 ] && echo true || echo false)" "$auto_line" "$time" > "$tmp" && mv -f -- "$tmp" "$CARD/helper.json"
}


# ---- Clearing last-played (asked for from the Tools menu; runs here, before EmulationStation keeps its own copy) ----

LAST_PLAYED_REQUEST="$CARD/last-played-request"
LAST_PLAYED_TIME_LIMIT=15
KEEP_COPIES=3

# Turns plays.jsonl and plays-totals.jsonl into "root<TAB>game" lines, one per game, unescaped. A line without a root
# field is on the home card (HOMEN).
KEEP_AWK='
function unesc(s,   out, i, n, c, d) {
  out = ""; n = length(s)
  for (i = 1; i <= n; i++) {
    c = substr(s, i, 1)
    if (c == "\\" && i < n) { i++; d = substr(s, i, 1); out = out (d == "n" ? "\n" : (d == "t" ? "\t" : d)) }
    else out = out c
  }
  return out
}
match($0, /"game":"(([^"\\]|\\.)*)"/) {
  g = unesc(substr($0, RSTART + 8, RLENGTH - 9))
  r = HOMEN
  if (index($0, ",\"root\":\"roms2\"}") > 0) r = "roms2"
  else if (index($0, ",\"root\":\"roms\"}") > 0) r = "roms"
  print r "\t" g
}'

# One gamelist.xml: each <game> block is one record (split on </game>). Blocks for kept games, and blocks with
# nothing to clear, are copied exactly. Only the playcount and lastplayed lines of the others are removed.
GAMELIST_AWK='
function unxml(s) {
  gsub(/&lt;/, "<", s); gsub(/&gt;/, ">", s); gsub(/&quot;/, "\"", s); gsub(/&apos;/, "\047", s); gsub(/&amp;/, "\\&", s)
  return s
}
function strip(rec) {
  gsub(/\n[ \t\r]*<playcount>[^<]*<\/playcount>/, "", rec)
  gsub(/\n[ \t\r]*<lastplayed>[^<]*<\/lastplayed>/, "", rec)
  gsub(/<playcount>[^<]*<\/playcount>/, "", rec)
  gsub(/<lastplayed>[^<]*<\/lastplayed>/, "", rec)
  return rec
}
function emit(rec,   p, key, out) {
  out = rec
  if (match(rec, /<path>[^<]*<\/path>/)) {
    p = unxml(substr(rec, RSTART + 6, RLENGTH - 13)); sub(/^\.\//, "", p)
    key = SYS "/" p
    # CARDN names the card this list is on. Empty (recovery copies) keeps a game kept on any card.
    if (CARDN == "" ? !(key in keepany) : !((CARDN "\t" key) in keep)) out = strip(rec)
  } else out = strip(rec)
  if (out != rec) changed++
  printf "%s", out
}
BEGIN {
  changed = 0
  while ((getline k < KEEPF) > 0) { keep[k] = 1; keepany[substr(k, index(k, "\t") + 1)] = 1 }
  close(KEEPF); RS = "</game>"; ORS = ""
}
NR > 1 { emit(pending); printf "</game>" }
{ pending = $0 }
END { if (NR > 0) emit(pending); print changed + 0 > "/dev/stderr" }'

# Keeps the newest copies of one file's dated copies, by name.
prune_copies() { # prefix dir
  local prefix="$1" dir="$2" f n=0 total
  local -a names=()
  for f in "$dir"/*; do
    [ -f "$f" ] || continue
    case "${f##*/}" in "$prefix".*.xml) names+=("${f##*/}") ;; esac
  done
  total=${#names[@]}
  mapfile -t names < <(printf '%s\n' "${names[@]}" | LC_ALL=C sort)
  total=${#names[@]}
  while [ "$total" -gt "$KEEP_COPIES" ]; do
    rm -f -- "$dir/${names[$n]}"
    n=$((n + 1)); total=$((total - 1))
  done
}

# Clears one gamelist.xml (or recovery copy). `sys` is the real console name, used to match kept games. `prefix` names
# the dated copy, and `cardn` is the card the list is on ("roms" or "roms2"; empty for recovery copies, which match a
# kept game on any card). Writes a dated copy first, then a temporary file, checks it, and renames it. A stop leaves whole files.
clear_one_list() { # file console keep-file copy-dir copy-prefix card
  local file="$1" sys="$2" keep="$3" copies="$4" copy_prefix="$5" cardn="$6" tmp old_games new_games old_size new_size changed prefix stamp copy_to n
  tmp="$file.rk3326-tmp"
  rm -f -- "$tmp"
  [ -f "$file" ] && [ ! -L "$file" ] || return 0
  old_games=$(grep -o '<game>' "$file" | wc -l | tr -d ' ')
  old_size=$(wc -c < "$file" | tr -d ' ')
  awk -v KEEPF="$keep" -v SYS="$sys" -v CARDN="$cardn" "$GAMELIST_AWK" "$file" > "$tmp" 2> "$tmp.count"
  changed=$(tail -n 1 "$tmp.count" 2>/dev/null)
  rm -f -- "$tmp.count"
  case "$changed" in ''|*[!0-9]*) changed=0 ;; esac
  if [ "$changed" -eq 0 ]; then rm -f -- "$tmp"; return 0; fi
  new_games=$(grep -o '<game>' "$tmp" | wc -l | tr -d ' ')
  new_size=$(wc -c < "$tmp" | tr -d ' ')
  if [ ! -s "$tmp" ] || [ "$new_games" != "$old_games" ] || [ "$new_size" -ge "$old_size" ]; then
    say "$file was not changed: the result did not check out"
    rm -f -- "$tmp"
    return 0
  fi
  mkdir -p "$copies" || { rm -f -- "$tmp"; return 0; }
  stamp=$(date +%Y%m%d-%H%M%S)
  prefix=$(printf '%s' "$copy_prefix" | tr -c 'A-Za-z0-9._-' '_')
  # A copy is never written over an earlier one: the same second gets -2, -3 and so on. No copy, no change.
  copy_to="$copies/$prefix.$stamp.xml"
  n=2
  while [ -e "$copy_to" ]; do copy_to="$copies/$prefix.$stamp-$n.xml"; n=$((n + 1)); done
  cp -p -- "$file" "$copy_to" && flush "$copy_to" && flush "$tmp" ||
    { rm -f -- "$copy_to" "$tmp"; return 0; }
  prune_copies "$prefix" "$copies"
  # The recovery copies belong to user ark, and must stay that way.
  chown --reference="$file" -- "$tmp" 2>/dev/null; chmod --reference="$file" -- "$tmp" 2>/dev/null
  mv -f -- "$tmp" "$file" || { rm -f -- "$tmp"; return 0; }
  printf '%s\n' "$changed" >> "$STATE/last-played-count.txt"
  return 0
}

clear_last_played() {
  local root_card="$FS$ROMS_ROOT" copies keep dir sub f sys pfx other total=0 files=0 rec="$FS/home/ark/.emulationstation/recovery"
  local -a dirs=("$root_card")
  mkdir -p "$STATE" || return 0
  copies="$root_card/.rk3326-studio/last-played"
  keep="$STATE/last-played-keep.txt"
  : > "$keep"
  for f in "$CARD/plays.jsonl" "$CARD/plays-totals.jsonl"; do
    [ -f "$f" ] && [ ! -L "$f" ] && awk -v HOMEN="$HOME_NAME" "$KEEP_AWK" "$f" >> "$keep" 2>/dev/null
  done
  rm -f -- "$STATE/last-played-count.txt"
  # The other games folder is only touched when it is really there (see games_card_ok).
  other=$(other_games_root) && dirs+=("$FS/$other")
  for dir in "${dirs[@]}"; do
    [ -d "$dir" ] && [ ! -L "$dir" ] || continue
    for sub in "$dir"/*/; do
      [ -d "$sub" ] && [ ! -L "${sub%/}" ] || continue
      # The copy of a list on the other card is named with its folder, so the same console on two cards keeps two copies.
      pfx=$(basename "${sub%/}")
      if [ "${dir##*/}" != "$HOME_NAME" ]; then pfx="${dir##*/}-$pfx"; fi
      clear_one_list "${sub}gamelist.xml" "$(basename "${sub%/}")" "$keep" "$copies" "$pfx" "${dir##*/}"
    done
  done
  if [ -d "$rec" ] && [ ! -L "$rec" ]; then
    for f in "$rec"/*.xml; do
      [ -f "$f" ] && [ ! -L "$f" ] || continue
      sys=$(basename "$f" .xml)
      clear_one_list "$f" "$sys" "$keep" "$copies" "recovery-$sys" ""
    done
    for sub in "$rec"/*/; do
      [ -d "$sub" ] && [ ! -L "${sub%/}" ] || continue
      sys=$(basename "${sub%/}")
      clear_one_list "${sub}gamelist.xml" "$sys" "$keep" "$copies" "recovery-$sys" ""
    done
  fi
  if [ -f "$STATE/last-played-count.txt" ]; then
    total=$(awk '{ s += $1 } END { print s + 0 }' "$STATE/last-played-count.txt")
    files=$(wc -l < "$STATE/last-played-count.txt" | tr -d ' ')
    rm -f -- "$STATE/last-played-count.txt"
    mkdir -p "$CARD" 2>/dev/null
    printf '%s\tcleared last played for %s games in %s files\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$total" "$files" >> "$CARD/handheld-changes.txt"
  fi
  rm -f -- "$keep"
  return 0
}

# dArkOSRE mounts the second card with nofail and a device timeout, so at this point it may not be mounted yet. Only
# when fstab names the other games folder is it waited for: up to 8 seconds, checked twice a second. If it still is not
# there, the clear goes on with what is there, and the change log says so.
fstab_names() { # folder name
  [ -f "$FS/etc/fstab" ] && [ ! -L "$FS/etc/fstab" ] || return 1
  awk -v M="/$1" '$1 !~ /^#/ && $2 == M { found = 1 } END { exit !found }' "$FS/etc/fstab"
}

# How long the start waits for a games card that is listed in fstab but not in yet (seconds).
CARD_WAIT_SECONDS=5
wait_for_games_card() {
  local name="" i
  for i in roms roms2; do
    [ "$i" = "$HOME_NAME" ] && continue
    fstab_names "$i" && name=$i
  done
  [ -n "$name" ] || return 0
  # A time budget, not a count: each look can take a mount check (1 s at most), so the wait ends within CARD_WAIT_SECONDS
  # plus about 1.5 s. The before unit's limit is added up from this (see handheld-unit-budget.test.ts).
  local start=$SECONDS
  while [ $((SECONDS - start)) -lt "$CARD_WAIT_SECONDS" ]; do
    other_games_root >/dev/null && return 0
    sleep 0.5
  done
  mkdir -p "$CARD" 2>/dev/null
  printf '%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "the games card was not in, so its lists were not changed" >> "$CARD/handheld-changes.txt"
  return 0
}

# Runs the clear as its own process with a time limit, after the wait for the games card. Whatever it has finished
# stays finished.
run_clear() {
  wait_for_games_card
  timeout "$LAST_PLAYED_TIME_LIMIT" bash "$0" clear-last-played
}

# ---- SSH for this computer (issue #32): our own key line, our own settings file, one service ----
#
# The desktop app writes a request on the card (ssh-request.txt). At each start, after EmulationStation, this stage
# does what the request asks, or nothing when the request is missing or broken. Everything it changes is written in
# the journal first, so "off" (and removing the app) can take back exactly those parts:
#   sshkey  our one line in the ark user's authorized_keys (marked "rk3326-studio"); other keys are never touched
#   sshdir  the ark user's .ssh folder, only when this stage made it
#   sshconf our own file in sshd_config.d (no password login, no root login, only user ark)
#   sshsvc  the ssh service: "was-off" means it is stopped on undo; "was-on" means it is restarted on undo
#   sshown  our own folder (var/lib/rk3326-studio/sshd), for a system with no Include line: our complete settings file
#   sshrun  our own copy of the service, started from that file: undo stops it (only when the process is ours)
# Two ways. A system whose sshd_config has the Include line reads our file in sshd_config.d and the service is restarted.
# A system without that line (original ArkOS) gets our own copy of the service for this start, on the system's port,
# with the system's service stopped while ours runs. Either way the system's sshd_config is never edited, every
# setting is checked with sshd's own test before anything is started, and a failed test takes everything back.
SSH_REQUEST="$CARD/ssh-request.txt"
SSH_ANSWER="$CARD/ssh-answer.txt"
SSH_HOME="$FS/home/ark"
SSH_DIR="$SSH_HOME/.ssh"
SSH_AUTH="$SSH_DIR/authorized_keys"
SSH_ETC="$FS/etc/ssh"
SSH_MAIN="$SSH_ETC/sshd_config"
SSH_DROPIN="$SSH_ETC/sshd_config.d/90-rk3326-studio.conf"
SSH_TAG="rk3326-studio"
SSH_HEADER="# Written by RetroMaxxed for the desktop app. Removed when SSH is turned off."
SSH_RESTART_AFTER=0
SSH_PORT_USED=22
# A system with no Include line (original ArkOS, OpenSSH 8.0) gets our own copy of the service for this start, in our
# own root-only folder (see ssh_turn_on_own). The system's sshd_config is never edited, and its service is stopped only
# while ours runs, and started again by undo when it was running before.
SSH_OWN="$VARLIB/sshd"
SSH_OWN_CONF="$SSH_OWN/sshd_config"
SSH_OWN_CANDIDATE="$SSH_OWN/sshd_config.new"
SSH_OWN_PID="$SSH_OWN/sshd.pid"
SSH_HOST_KEY="$SSH_ETC/ssh_host_ed25519_key"
# How often to look for an address, 2 seconds apart: Wi-Fi often connects some seconds after the menu is up.
SSH_LOOKS=8
[ -n "$FS" ] && SSH_LOOKS="${RK3326_SSH_TEST_LOOKS:-1}"

# Test-only: stops the stage at a named step, as a power cut would. Honoured only with a test root.
ssh_crash() {
  if [ -n "$FS" ] && [ "${RK3326_SSH_TEST_CRASH:-}" = "$1" ]; then exit 137; fi
  return 0
}

ssh_note() { # text
  mkdir -p "$CARD" 2>/dev/null
  printf '%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >> "$CARD/handheld-changes.txt"
}

# The same note, written only when the list does not have it yet: a fact about the system, not an event.
ssh_note_once() { # text
  grep -qF -- "$1" "$CARD/handheld-changes.txt" 2>/dev/null || ssh_note "$1"
}

# Reads the request. Returns 1 when there is none, or when it is not exactly the shape the desktop writes.
# Sets SSH_WISH (on, off, or until) and SSH_UNTIL, and SSH_KEYLINE. Nothing is trusted beyond these checks.
ssh_read_request() {
  local size re_key re_until
  local -a rl=()
  local LC_ALL=C
  SSH_WISH="" SSH_UNTIL="" SSH_KEYLINE=""
  [ -f "$SSH_REQUEST" ] && [ ! -L "$SSH_REQUEST" ] || return 1
  size=$(wc -c < "$SSH_REQUEST" | tr -d ' ') || return 1
  case "$size" in ''|*[!0-9]*) return 1;; esac
  [ "$size" -le 1024 ] || return 1
  [ "$(tail -c 1 -- "$SSH_REQUEST" | wc -l | tr -d ' ')" = 1 ] || return 1
  mapfile -t rl < "$SSH_REQUEST"
  [ "${#rl[@]}" = 3 ] || return 1
  [ "${rl[0]}" = "format=1" ] || return 1
  re_until='^wish=until=([0-9]{4}-[0-9]{2}-[0-9]{2})$'
  re_key='^key=(ssh-ed25519 [A-Za-z0-9+/]{68})$'
  case "${rl[1]}" in
    wish=on) SSH_WISH=on ;;
    wish=off) SSH_WISH=off ;;
    *)
      [[ "${rl[1]}" =~ $re_until ]] || return 1
      SSH_UNTIL="${BASH_REMATCH[1]}"
      [ "$(date -u -d "$SSH_UNTIL" +%F 2>/dev/null)" = "$SSH_UNTIL" ] || return 1
      SSH_WISH=until
      ;;
  esac
  [[ "${rl[2]}" =~ $re_key ]] || return 1
  SSH_KEYLINE="${BASH_REMATCH[1]}"
  # Every ed25519 key starts with this text; the full blob is checked by the desktop app.
  [ "${SSH_KEYLINE:12:20}" = "AAAAC3NzaC1lZDI1NTE5" ] || return 1
  return 0
}

# True when the wish says SSH should be on today. An "until" date counts as on through that day.
ssh_wish_on_today() {
  case "$SSH_WISH" in
    on) return 0 ;;
    off) return 1 ;;
    until) local today; today=$(date -u +%F 2>/dev/null) || return 1; [[ "$today" > "$SSH_UNTIL" ]] && return 1; return 0 ;;
  esac
  return 1
}

# The parts this stage needs are all there. A system that is not known (no sshd, no system settings file, no service
# unit, no home folder) gets nothing written at all.
ssh_parts_known() {
  # sshd starts itself again on its own (it re-executes), so it must be run by its full path.
  SSHD_BIN=$(command -v sshd 2>/dev/null) || return 1
  case "$SSHD_BIN" in /*) ;; *) return 1 ;; esac
  [ -f "$SSH_MAIN" ] && [ ! -L "$SSH_MAIN" ] || return 1
  [ -f "$FS/lib/systemd/system/ssh.service" ] || [ -f "$FS/usr/lib/systemd/system/ssh.service" ] ||
    [ -f "$FS/etc/systemd/system/ssh.service" ] || return 1
  [ -d "$SSH_HOME" ] && [ ! -L "$SSH_HOME" ] || return 1
  return 0
}

# True when the system's settings read our settings file through their own Include line (newer OpenSSH, dArkOS).
ssh_has_include() {
  grep -Eq '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf' "$SSH_MAIN"
}

ssh_marked_line() { printf '%s %s' "$SSH_KEYLINE" "$SSH_TAG"; }

ssh_key_present() {
  [ -f "$SSH_AUTH" ] && grep -qxF -- "$(ssh_marked_line)" "$SSH_AUTH"
}

SSH_UNKNOWN="SSH could not be set up: this system does not have the parts it needs. Nothing was changed."

# True when the journal has a key line of ours that is not the one in the request.
ssh_other_key_added() {
  [ -r "$MANIFEST" ] || return 1
  ENV_WANT="$(ssh_marked_line)" awk -F'\t' '$1 == "sshkey" && $2 == "ssh" && $4 != ENVIRON["ENV_WANT"] { found = 1 }
    END { exit !found }' "$MANIFEST"
}

# Adds our line to authorized_keys. Keeps the owner of the file and folder. A file with no final line break gets one
# first, and the journal says so, so undo can take that break back too.
ssh_add_key() {
  local nl=- marked
  marked=$(ssh_marked_line)
  if [ -s "$SSH_AUTH" ] && [ "$(tail -c 1 -- "$SSH_AUTH" | wc -l | tr -d ' ')" = 0 ]; then nl=nl; fi
  [ -e "$SSH_AUTH" ] || nl=created
  journal sshkey ssh "$SSH_AUTH" "$marked" "$nl" || return 1
  ssh_crash key-journal
  if [ ! -e "$SSH_AUTH" ]; then
    : > "$SSH_AUTH" || return 1
    chown --reference="$SSH_HOME" -- "$SSH_AUTH" 2>/dev/null
  fi
  if [ "$nl" = nl ]; then printf '\n' >> "$SSH_AUTH" || return 1; fi
  printf '%s\n' "$marked" >> "$SSH_AUTH" || return 1
  flush "$SSH_AUTH"
  ssh_crash key-written
  return 0
}

ssh_write_dropin() {
  local tmp="$SSH_DROPIN.rk3326-tmp"
  journal sshconf ssh "$SSH_DROPIN" - - || return 1
  ssh_crash conf-journal
  {
    printf '%s\n' "$SSH_HEADER"
    printf '%s\n' 'PasswordAuthentication no' 'KbdInteractiveAuthentication no' 'PermitRootLogin no' \
      'PubkeyAuthentication yes' 'AllowUsers ark' 'AllowTcpForwarding no' 'AllowAgentForwarding no' 'GatewayPorts no' \
      'PermitTunnel no' 'X11Forwarding no'
  } > "$tmp" || { rm -f -- "$tmp"; return 1; }
  flush "$tmp"
  mv -f -- "$tmp" "$SSH_DROPIN" || { rm -f -- "$tmp"; return 1; }
  ssh_crash conf-written
  return 0
}

# The effective settings, as sshd itself reads them from the file given ($1).
ssh_effective_ok() { # settings file
  local out want
  # Asked for user ark from another computer, so a Match block in the file counts too.
  out=$(timeout 10 sshd -T -f "$1" -C user=ark,host=other,addr=192.0.2.1 2>/dev/null) || return 1
  printf '%s\n' "$out" | grep -qx 'passwordauthentication no' || return 1
  # The second way to type a password. Older versions of sshd call it by its older name.
  printf '%s\n' "$out" | grep -Eqx '(kbdinteractive|challengeresponse)authentication no' || return 1
  printf '%s\n' "$out" | grep -Eqx '(kbdinteractive|challengeresponse)authentication yes' && return 1
  printf '%s\n' "$out" | grep -qx 'permitrootlogin no' || return 1
  printf '%s\n' "$out" | grep -qx 'allowusers ark' || return 1
  printf '%s\n' "$out" | grep -qx 'pubkeyauthentication yes' || return 1
  # No forwarding of any kind, and no tunnels.
  for want in allowtcpforwarding allowagentforwarding gatewayports permittunnel x11forwarding; do
    printf '%s\n' "$out" | grep -qx "$want no" || return 1
  done
  return 0
}

# Writes the answer the desktop app reads: state, address, port, the host key's fingerprint and the day. When the
# address or fingerprint cannot be found, the old answer is removed rather than left to look current.
ssh_write_answer() { # on|off
  local state="$1" addr="" look fp day tmp="$SSH_ANSWER.rk3326-tmp" re_ip='^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$'
  local re_fp='^SHA256:[A-Za-z0-9+/]{43}$'
  if [ "$state" = off ]; then
    day=$(date -u +%F 2>/dev/null)
    [[ "$day" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { rm -f -- "$SSH_ANSWER"; return 0; }
    printf 'format=1\nstate=off\naddress=-\nport=-\nfingerprint=-\nday=%s\n' "$day" > "$tmp" || { rm -f -- "$tmp"; return 1; }
    flush "$tmp"
    mv -f -- "$tmp" "$SSH_ANSWER"
    return 0
  fi
  for look in $(seq 1 "$SSH_LOOKS"); do
    [ "$look" = 1 ] || sleep 2
    addr=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit } }')
    [ -z "$addr" ] || break
  done
  fp=$(ssh-keygen -lf "$FS/etc/ssh/ssh_host_ed25519_key.pub" 2>/dev/null | awk '{ print $2 }')
  day=$(date -u +%F 2>/dev/null)
  if ! [[ "$addr" =~ $re_ip && "$fp" =~ $re_fp && "$day" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
    rm -f -- "$SSH_ANSWER"
    ssh_note "SSH is on, but the address or host key could not be read, so the desktop app was not told."
    return 0
  fi
  printf 'format=1\nstate=on\naddress=%s\nport=%s\nfingerprint=%s\nday=%s\n' "$addr" "$SSH_PORT_USED" "$fp" "$day" > "$tmp" || { rm -f -- "$tmp"; return 1; }
  flush "$tmp"
  mv -f -- "$tmp" "$SSH_ANSWER"
  return 0
}

# The key line and the ark user's .ssh folder, with each piece journaled first. Returns 1 when that failed.
ssh_put_key() {
  if ! [ -d "$SSH_DIR" ]; then
    journal sshdir ssh "$SSH_DIR" || return 1
    mkdir -p -- "$SSH_DIR" || return 1
    chmod 700 -- "$SSH_DIR" 2>/dev/null
    chown --reference="$SSH_HOME" -- "$SSH_DIR" 2>/dev/null
  fi
  if ! ssh_key_present; then
    ssh_add_key || return 1
    [ -f "$SSH_AUTH" ] && chown --reference="$SSH_HOME" -- "$SSH_AUTH" 2>/dev/null
    chmod 600 -- "$SSH_AUTH" 2>/dev/null
  fi
  return 0
}

# The port the system's sshd listens on: its first "Port" line, or 22 when there is none.
ssh_port_read() {
  local p
  p=$(awk 'tolower($1) == "port" && $2 ~ /^[0-9]+$/ { print $2; exit }' "$SSH_MAIN" 2>/dev/null)
  [ -n "$p" ] || p=22
  case "$p" in ''|*[!0-9]*) return 1 ;; esac
  [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || return 1
  SSH_PORT_USED=$p
  return 0
}

# True when something listens on the port. In a test root, a marker file (run/test-busy-PORT) stands for another
# program, and the system's service counts while it is running. Otherwise the kernel's list of listening sockets.
ssh_port_busy() { # port
  local hex
  if [ -n "$FS" ]; then
    [ -e "$FS/run/test-busy-$1" ] && return 0
    [ "$1" = "$SSH_PORT_USED" ] && systemctl is-active -q ssh.service 2>/dev/null && return 0
    return 1
  fi
  local f
  # The port is the last four hex digits of the local address; state 0A is LISTEN. Each file is read on its own, since
  # a system without IPv6 has no tcp6 file.
  printf -v hex '%04X' "$1"
  for f in /proc/net/tcp /proc/net/tcp6; do
    [ -r "$f" ] || continue
    awk -v h="$hex" '$4 == "0A" && substr($2, length($2) - 3) == h { found = 1 } END { exit !found }' "$f" && return 0
  done
  return 1
}

# True when the process id ($1) is ours: its command line names our settings file.
ssh_own_running() { # pid
  [ -r "/proc/$1/cmdline" ] && tr '\0' ' ' < "/proc/$1/cmdline" | grep -qF -- "$SSH_OWN_CONF"
}

# Stops our own copy of the service, from the id in its pid file, only when that process is ours. Waits up to 5 seconds.
ssh_own_stop() {
  local pid i
  [ -f "$SSH_OWN_PID" ] && [ ! -L "$SSH_OWN_PID" ] || return 0
  pid=$(head -c 12 -- "$SSH_OWN_PID" | tr -d '\n')
  case "$pid" in ''|*[!0-9]*) return 0 ;; esac
  ssh_own_running "$pid" || return 0
  kill -TERM "$pid" 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10; do
    ssh_own_running "$pid" || return 0
    sleep 0.5
  done
  kill -KILL "$pid" 2>/dev/null
  ssh_own_running "$pid" && return 1
  return 0
}

# Our complete settings for one start: nothing is taken from the system's file except the port and the host key.
# The older name ChallengeResponseAuthentication is used: OpenSSH 8.0 (original ArkOS) knows it and the newer name,
# and so does every older release, which only knows this one. Newer releases still read it.
ssh_write_own_config() { # file
  printf '%s\n' "$SSH_HEADER" \
    '# Our own complete settings for one start. The system'"'"'s sshd_config is not used.' \
    "Port $SSH_PORT_USED" \
    "HostKey $SSH_HOST_KEY" \
    "PidFile $SSH_OWN_PID" \
    'LogLevel INFO' \
    'SyslogFacility AUTH' \
    'LoginGraceTime 30' \
    'StrictModes yes' \
    'MaxAuthTries 3' \
    'PubkeyAuthentication yes' \
    'AuthorizedKeysFile .ssh/authorized_keys' \
    'PasswordAuthentication no' \
    'ChallengeResponseAuthentication no' \
    'PermitEmptyPasswords no' \
    'PermitRootLogin no' \
    'AllowUsers ark' \
    'UsePAM yes' \
    'X11Forwarding no' \
    'AllowTcpForwarding no' \
    'AllowAgentForwarding no' \
    'GatewayPorts no' \
    'PermitTunnel no' \
    'PermitUserEnvironment no' \
    'PrintMotd no' \
    'UseDNS no' > "$1"
}

# Decides which way this system's SSH is set up. Nothing is written for a system that is not known.
ssh_turn_on() {
  if ! ssh_parts_known; then
    # Said once, not at every start.
    ssh_note_once "$SSH_UNKNOWN"
    return 0
  fi
  # sshd checks its privilege-separation folder even for its own tests. systemd makes that folder only when the ssh
  # service starts, and /run is empty after every start, so it is made here. It lives in /run and is not journaled.
  [ -d "$FS/run/sshd" ] || mkdir -m 755 -- "$FS/run/sshd" 2>/dev/null
  # The request holds one key. A key added for another computer goes first, so an old computer cannot keep connecting.
  if ssh_other_key_added; then ssh_turn_off; fi
  if ssh_has_include; then
    ssh_turn_on_include
  else
    ssh_turn_on_own
  fi
  return 0
}

# A system whose settings include ours (dArkOS and newer): our file in sshd_config.d, the service restarted.
ssh_turn_on_include() {
  local was_on=0
  [ -d "$SSH_ETC/sshd_config.d" ] && [ ! -L "$SSH_ETC/sshd_config.d" ] || { ssh_note "$SSH_UNKNOWN"; return 0; }
  entry_exists ssh sshsvc ssh.service && was_on=1
  ssh_put_key || { ssh_turn_off; return 0; }
  if ! { [ -f "$SSH_DROPIN" ] && head -n 1 -- "$SSH_DROPIN" | grep -qxF -- "$SSH_HEADER"; }; then
    ssh_write_dropin || { ssh_turn_off; return 0; }
  fi
  # sshd's own test of the whole configuration, before anything is restarted. Failing it puts everything back.
  if ! timeout 10 sshd -t -f "$SSH_MAIN" >/dev/null 2>&1; then
    ssh_note "The SSH settings did not pass sshd's own test, so SSH was left off."
    ssh_turn_off
    return 0
  fi
  if ! ssh_effective_ok "$SSH_MAIN"; then
    ssh_note "SSH did not start with password login off, so SSH was left off."
    ssh_turn_off
    return 0
  fi
  ssh_crash test-passed
  if ! entry_exists ssh sshsvc ssh.service; then
    local active=0
    systemctl is-active -q ssh.service 2>/dev/null && active=1
    journal sshsvc ssh ssh.service "$([ "$active" = 1 ] && echo was-on || echo was-off)" || return 0
  fi
  ssh_crash svc-journal
  if ! timeout 15 systemctl restart ssh.service >/dev/null 2>&1; then
    ssh_note "The SSH service did not start, so SSH was left off."
    ssh_turn_off
    return 0
  fi
  ssh_crash started
  ssh_write_answer on
  [ "$was_on" = 1 ] || ssh_note "SSH is on for this computer's key, with password login off."
  return 0
}

# A system with no Include line (original ArkOS, OpenSSH 8.0): our own copy of the service, for this start only.
# Order: the folder is journaled, then the settings are written and tested, and only then the key, the port check
# and the change of service. A failed test or a busy port takes back what was written, and says why. The system's
# sshd_config and its enabled state are never touched; the system service is stopped only while ours runs.
ssh_turn_on_own() {
  local sys_active=0 was_own=0
  if ! [ -f "$SSH_HOST_KEY" ] || [ -L "$SSH_HOST_KEY" ]; then
    ssh_note_once "SSH could not be set up: this system has no SSH host key. Nothing was changed."
    return 0
  fi
  if ! ssh_port_read; then
    ssh_note_once "SSH could not be set up: the port in sshd_config is not a number. Nothing was changed."
    return 0
  fi
  entry_exists ssh sshrun "$SSH_OWN_PID" && was_own=1
  if ! entry_exists ssh sshown "$SSH_OWN"; then
    journal sshown ssh "$SSH_OWN" - - || { ssh_note "SSH could not be set up: the change could not be written down. Nothing was changed."; return 0; }
  fi
  mkdir -p -- "$SSH_OWN" && chmod 700 -- "$SSH_OWN" || { ssh_turn_off; return 0; }
  ssh_crash own-folder
  ssh_write_own_config "$SSH_OWN_CANDIDATE" || { ssh_turn_off; return 0; }
  # Tested before anything else changes: sshd's own test, then its effective settings.
  if ! timeout 10 sshd -t -f "$SSH_OWN_CANDIDATE" >/dev/null 2>&1; then
    ssh_note "The SSH settings for this start did not pass sshd's own test, so SSH was left off. The system's file was not changed."
    ssh_turn_off
    return 0
  fi
  if ! ssh_effective_ok "$SSH_OWN_CANDIDATE"; then
    ssh_note "SSH did not start with password login off, so SSH was left off. The system's file was not changed."
    ssh_turn_off
    return 0
  fi
  ssh_crash candidate-tested
  systemctl is-active -q ssh.service 2>/dev/null && sys_active=1
  if [ "$sys_active" = 0 ] && ssh_port_busy "$SSH_PORT_USED"; then
    ssh_note "Port $SSH_PORT_USED is in use by another program, so SSH was left off. The system's file was not changed."
    ssh_turn_off
    return 0
  fi
  ssh_put_key || { ssh_turn_off; return 0; }
  mv -f -- "$SSH_OWN_CANDIDATE" "$SSH_OWN_CONF" || { ssh_turn_off; return 0; }
  ssh_crash own-conf
  if ! entry_exists ssh sshsvc ssh.service; then
    journal sshsvc ssh ssh.service "$([ "$sys_active" = 1 ] && echo was-on || echo was-off)" || { ssh_turn_off; return 0; }
  fi
  ssh_crash svc-journal
  if [ "$sys_active" = 1 ]; then
    if ! timeout 15 systemctl stop ssh.service >/dev/null 2>&1; then
      ssh_note "The system's SSH service did not stop, so SSH was left off."
      ssh_turn_off
      return 0
    fi
    ssh_crash svc-stopped
    local i
    for i in 1 2 3 4 5 6 7 8 9 10; do ssh_port_busy "$SSH_PORT_USED" || break; sleep 1; done
    if ssh_port_busy "$SSH_PORT_USED"; then
      ssh_note "Port $SSH_PORT_USED stayed busy after the system's SSH service stopped, so SSH was left off."
      ssh_turn_off
      return 0
    fi
  fi
  # Our service, started in the background by sshd itself. Its pid file is the only record of the process.
  entry_exists ssh sshrun "$SSH_OWN_PID" || journal sshrun ssh "$SSH_OWN_PID" - - || { ssh_turn_off; return 0; }
  ssh_crash run-journal
  rm -f -- "$SSH_OWN_PID"
  timeout 15 "$SSHD_BIN" -f "$SSH_OWN_CONF" >/dev/null 2>&1
  local ok=0 look pid
  for look in 1 2 3 4 5; do
    pid=$(head -c 12 -- "$SSH_OWN_PID" 2>/dev/null | tr -d '\n')
    if [ -n "$pid" ] && [[ "$pid" =~ ^[0-9]+$ ]] && ssh_own_running "$pid"; then ok=1; break; fi
    sleep 1
  done
  # On a real system the port must also be listening. A test root has no such socket, so its check is the process.
  if [ "$ok" = 1 ] && [ -z "$FS" ] && ! ssh_port_busy "$SSH_PORT_USED"; then ok=0; fi
  ssh_crash started
  if [ "$ok" != 1 ]; then
    ssh_note "Our SSH service did not start on port $SSH_PORT_USED, so SSH was left off and the system's service was put back."
    ssh_turn_off
    return 0
  fi
  ssh_write_answer on
  [ "$was_own" = 1 ] || ssh_note "SSH is on for this computer's key, with password login off. The system's SSH service is stopped while it runs."
  return 0
}

# Takes back everything this stage journaled for SSH, newest first. Other keys and other settings are not touched.
ssh_turn_off() {
  local had=0
  [ -r "$MANIFEST" ] && awk -F'\t' '$2 == "ssh" { found = 1 } END { exit !found }' "$MANIFEST" && had=1
  SSH_RESTART_AFTER=0
  restore_matching ssh
  ssh_crash off-restored
  ssh_after_undo
  ssh_crash off-answer
  if [ "$had" = 1 ] || [ -f "$SSH_ANSWER" ]; then ssh_write_answer off; fi
  [ "$had" = 1 ] && ssh_note "SSH was turned off: our key line, our settings file and the service were put back."
  return 0
}

# Restarts the service once when it was running before SSH was turned on, so it runs without our settings.
ssh_after_undo() {
  if [ "$SSH_RESTART_AFTER" = 1 ]; then
    timeout 15 systemctl restart ssh.service >/dev/null 2>&1
    SSH_RESTART_AFTER=0
  fi
  return 0
}

# Decides from the request what to do. No request, or a broken one, changes nothing.
apply_ssh() {
  ssh_read_request || return 0
  if ssh_wish_on_today; then
    ssh_turn_on
  else
    ssh_turn_off
  fi
  return 0
}

# ---- Save copies: a second copy of each save, kept on the card by this app ----
# Off unless settings say saveCopies=1. The copies sit in <games folder>/rk3326-studio/save-copies/ (see the desktop
# app's save-copies.ts, which reads the same files):
#   index.tsv        "#next<TAB>id<TAB>counter" first, then one line per save:
#                    keyhex<TAB>root<TAB>id<TAB>source size<TAB>source mtime<TAB>last counter<TAB>last bytes
#   s/<id>-<counter>.save   one file per version. Versions are ordered by the counter, never by date.
# A save that is empty, much smaller than its last copy, or gone never replaces a copy. The oldest versions beyond
# SAVE_KEEP are the only ones removed, and only these files. Each copy is written under a temporary name, synced,
# compared with the save, then renamed. A stop leaves whole files, and the next run clears the temporary names.
# The copies go on the other games card when there is one (a save on a card is copied to the other card).

SAVE_KEEP=5
SAVE_MAX_BYTES=4194304
SAVE_LIMIT_BYTES=268435456
SAVE_TIME_LIMIT=40
# A start checks this many saves (the rest on later starts, in turn); the game-end pass checks every save.
SAVE_SHORT_BATCH=200
# The save-file endings from data/save-types.json, written in when the app is built.
#@@SAVE_EXTENSIONS@@
SAVE_STORE_NAME="save-copies"

# The save-name pattern, built once from the endings above and the two state patterns (data/save-types.json).
save_re_build() {
  local e alt=""
  for e in $SAVE_EXTENSIONS; do alt+="|${e//./\\.}"; done
  SAVE_RE="(${alt#|})\$|\\.state[0-9]|\\.state.*\\.png\$"
  # The same names for find, as -iname globs: a glob's * matches a new line in a name, a regular expression's "." does not.
  FIND_ARGS=()
  for e in $SAVE_EXTENSIONS; do FIND_ARGS+=(-iname "*$e" -o); done
  FIND_ARGS+=(-iname '*.state[0-9]*' -o -iname '*.state*.png')
}

# True when the file name is a save (or save state, or its picture), as data/save-types.json says.
save_name_ok() {
  [[ ${1,,} =~ $SAVE_RE ]]
}

# Hex of a string, one byte at a time, in bash only. Sets HEX_OUT (no process per name).
hex_of() {
  local s="$1" out="" i c
  local LC_ALL=C
  for (( i = 0; i < ${#s}; i++ )); do
    printf -v c '%02x' "'${s:i:1}"
    out+=$c
  done
  HEX_OUT=$out
}

# The reverse of hex_of, for the restore screen. Prints nothing for a string that is not even hex.
unhex() {
  local h="$1" out="" i c
  case "$h" in ''|*[!0-9a-f]*) return 1 ;; esac
  [ $(( ${#h} % 2 )) -eq 0 ] || return 1
  for (( i = 0; i < ${#h}; i += 2 )); do
    printf -v c "\\x${h:i:2}"
    out+=$c
  done
  printf '%s' "$out"
}

# A modification time as digits: whole seconds, then nine decimals. find's %T@ and this agree on it.
# Sets MT_OUT (not printed: a subshell per save would cost more than the check).
norm_mtime() { # raw
  local int="${1%%.*}" frac=""
  [ "$int" != "$1" ] && frac="${1#*.}"
  frac="${frac}000000000"
  MT_OUT="$int${frac:0:9}"
}

# Index of one store, loaded by index_read: IDX["root/keyhex"]="id srcsize srcmtime counter bytes".
declare -A IDX=()
IDX_NEXT_ID=1
IDX_NEXT_CTR=1
STORE_DIR=""

index_read() { # store folder
  local line k r id ss sm lc lb kd n=0
  IDX=()
  IDX_NEXT_ID=1
  IDX_NEXT_CTR=1
  STORE_DIR="$1"
  [ -f "$STORE_DIR/index.tsv" ] && [ ! -L "$STORE_DIR/index.tsv" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    n=$((n + 1)); [ "$n" -le 20000 ] || break
    case "$line" in
      '#next'$'\t'*)
        IFS=$'\t' read -r _ id lc <<< "$line"
        case "$id$lc" in *[!0-9]*|'') ;; *) IDX_NEXT_ID=$id; IDX_NEXT_CTR=$lc ;; esac
        ;;
      *)
        IFS=$'\t' set -- $line; IFS=$' \t\n'
        k=$1 r=$2 id=$3 ss=$4 sm=$5 lc=$6 lb=$7 kd=${8:-}
        case "$r" in roms|roms2) ;; *) continue ;; esac
        case "$k" in ''|*[!0-9a-f]*) continue ;; esac
        case "$id$ss$sm$lc$lb" in *[!0-9]*|'') continue ;; esac
        # The kind column is new: an older index has none, and its saves count as in-game saves.
        case "$kd" in s) ;; *) kd=i ;; esac
        IDX["$r/$k"]="$id $ss $sm $lc $lb $kd"
        ;;
    esac
  done < <(head -c 4194304 -- "$STORE_DIR/index.tsv")
  # The counters must be ahead of every entry, whatever the header says.
  for k in "${!IDX[@]}"; do
    set -- ${IDX[$k]}; id=$1; lc=$4
    [ "$id" -lt "$IDX_NEXT_ID" ] || IDX_NEXT_ID=$((id + 1))
    [ "$lc" -lt "$IDX_NEXT_CTR" ] || IDX_NEXT_CTR=$((lc + 1))
  done
  return 0
}

index_write() {
  local tmp="$STORE_DIR/index.tsv.tmp" k id ss sm lc lb kd
  { printf '#next\t%s\t%s\n' "$IDX_NEXT_ID" "$IDX_NEXT_CTR"
    for k in "${!IDX[@]}"; do
      read -r id ss sm lc lb kd <<< "${IDX[$k]}"
      printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "${k#*/}" "${k%%/*}" "$id" "$ss" "$sm" "$lc" "$lb" "${kd:-i}"
    done
  } > "$tmp" && sync -- "$tmp" 2>/dev/null && mv -f -- "$tmp" "$STORE_DIR/index.tsv" 2>/dev/null || rm -f -- "$tmp"
  return 0
}

# Test stop points: RK3326_SAVECOPY_TEST_CRASH=<stage> ends the run at that step, as a power cut would (FS set only).
save_crash() {
  if [ -n "$FS" ] && [ "${RK3326_SAVECOPY_TEST_CRASH:-}" = "$1" ]; then exit 137; fi
  return 0
}

# The file of one version: s/<id>-<counter>.save, both numbers padded so that names sort by counter.
version_path() { # id counter
  local a b
  printf -v a '%06d' "$1"
  printf -v b '%09d' "$2"
  printf '%s/s/%s-%s.save' "$STORE_DIR" "$a" "$b"
}

# Removes the oldest versions of one save beyond SAVE_KEEP, each with its record. The good copy is never one of them:
# the good copy is the newest version at least half as big as the biggest kept. A save may shrink on purpose (a new game
# over an old one), so the small version is kept too, and the good copy stays beside it.
prune_versions() { # id
  local a f i n big=0 gi=-1 removed=0 size
  local -a list=() sizes=()
  printf -v a '%06d' "$1"
  for f in "$STORE_DIR/s/$a-"*.save; do
    [ -f "$f" ] && [ ! -L "$f" ] && list+=("$f")
  done
  n=${#list[@]}
  [ "$n" -gt "$SAVE_KEEP" ] || return 0
  for (( i = 0; i < n; i++ )); do
    size=$(stat -c %s -- "${list[i]}" 2>/dev/null) || return 0
    case "$size" in ''|*[!0-9]*) return 0 ;; esac
    sizes[i]=$size
    [ "$size" -gt "$big" ] && big=$size
  done
  for (( i = n - 1; i >= 0; i-- )); do
    if [ $(( sizes[i] * 2 )) -ge "$big" ]; then gi=$i; break; fi
  done
  for (( i = 0; i < n && n - removed > SAVE_KEEP; i++ )); do
    [ "$i" -eq "$gi" ] && continue
    rm -f -- "${list[i]}" "${list[i]%.save}.sha"
    PRUNED=1
    removed=$((removed + 1))
    save_crash pruned-one
  done
  return 0
}

# The record of one version: s/<id>-<counter>.sha, "sha256 bytes". The desktop app and a restore check the copy against it.
# Order: copy under a temporary name, sync, compare with the save, record, rename the copy into place, then the index
# (written by the caller). A stop leaves at most a temporary file or a record with no copy, and neither is ever read as one.
# The file name of one version, without its folder.
version_name() { # id counter
  local a b
  printf -v a '%06d' "$1"
  printf -v b '%09d' "$2"
  printf '%s-%s.save' "$a" "$b"
}

store_version() { # root keyhex id src size mtime kind
  local root="$1" key="$2" id="$3" src="$4" size="$5" mtime="$6" kd="${7:-i}" ctr vp tmp sum recf
  NEW_OK=0
  PRUNED=0
  NEW_CTR=0
  ctr=$IDX_NEXT_CTR
  vp=$(version_path "$id" "$ctr")
  # A version a stop left without its index line is never written over: the counter moves past it.
  while [ -e "$vp" ]; do ctr=$((ctr + 1)); vp=$(version_path "$id" "$ctr"); done
  tmp="$vp.tmp"
  recf="${vp%.save}.sha"
  rm -f -- "$tmp"
  cp -- "$src" "$tmp" 2>/dev/null || { rm -f -- "$tmp"; LAST_FAIL=read; return 0; }
  save_crash copied
  sync -- "$tmp" 2>/dev/null
  if ! cmp -s -- "$src" "$tmp"; then rm -f -- "$tmp"; LAST_FAIL=read; return 0; fi
  sum=$(sha256sum -- "$tmp" 2>/dev/null | cut -d' ' -f1)
  case "$sum" in ''|*[!0-9a-f]*) rm -f -- "$tmp"; return 0 ;; esac
  [ "${#sum}" -eq 64 ] || { rm -f -- "$tmp"; return 0; }
  printf '%s %s %s\n' "$sum" "$size" "$kd" > "$recf.tmp" && sync -- "$recf.tmp" 2>/dev/null && mv -f -- "$recf.tmp" "$recf" 2>/dev/null || { rm -f -- "$tmp" "$recf.tmp"; return 0; }
  save_crash recorded
  if ! mv -f -- "$tmp" "$vp" 2>/dev/null; then rm -f -- "$tmp" "$recf"; return 0; fi
  save_crash renamed
  IDX_NEXT_CTR=$((ctr + 1))
  IDX["$root/$key"]="$id $size $mtime $ctr $size $kd"
  NEW_CTR=$ctr
  NEW_OK=1
  prune_versions "$id"
  return 0
}

# Clears the copies of this app on both games folders, when the settings ask for it (turned off with the removal
# answered yes on the desktop). Only the save-copies folder is removed.
save_copies_remove() {
  local r d
  for r in roms roms2; do
    d="$FS/$r/rk3326-studio/$SAVE_STORE_NAME"
    [ -L "$d" ] && continue
    [ -d "$d" ] || continue
    rm -rf -- "$d"
  done
  return 0
}

# Room, in bytes. In-game saves and save states share SAVE_LIMIT_BYTES, but states may use at most SAVE_STATE_LIMIT_BYTES,
# so a full card of states never crowds out in-game saves. Free space on the card is kept above SAVE_RESERVE_BYTES
# (the larger of 200 MB and 2 % of the card); when it is not, nothing new is written.
SAVE_STATE_LIMIT_BYTES=100663296
SAVE_RESERVE_MIN_BYTES=209715200

# Counters for the one status line the desktop shows (see write_save_status).
SC_COPIED=0 SC_TOO_BIG=0 SC_EMPTY=0 SC_NO_ROOM=0 SC_READ=0 SC_WRITE=0 SC_STOPPED=0
LAST_FAIL=""

# The copies' own folder: size, and how much of it is free. Test hooks only when FS is set.
store_space() { # store folder -> sets FREE_BYTES TOTAL_BYTES RESERVE_BYTES
  local line total avail
  if [ -n "$FS" ] && [ -n "${RK3326_SAVECOPY_TEST_FREE_KB:-}" ]; then
    avail=$RK3326_SAVECOPY_TEST_FREE_KB; total=$(( RK3326_SAVECOPY_TEST_FREE_KB * 4 ))
  else
    line=$(df -Pk -- "$1" 2>/dev/null | awk 'NR == 2 { print $2, $4 }')
    set -- $line
    total=${1:-0}; avail=${2:-0}
  fi
  case "$total$avail" in *[!0-9]*|'') total=0; avail=0 ;; esac
  FREE_BYTES=$(( avail * 1024 )); TOTAL_BYTES=$(( total * 1024 ))
  RESERVE_BYTES=$(( TOTAL_BYTES / 50 ))
  [ "$RESERVE_BYTES" -ge "$SAVE_RESERVE_MIN_BYTES" ] || RESERVE_BYTES=$SAVE_RESERVE_MIN_BYTES
}

# Kind of a save from its name: a save state (and its picture) or an in-game save.
kind_of_name() { # name -> prints s or i
  local n="${1,,}"
  if [[ $n =~ \.state ]]; then printf s; else printf i; fi
}

# Usage of the copies folder: total bytes and state bytes, from the records (one awk, no per-version work).
store_usage() {
  local t st
  set -- $(awk '{ t += $2; if ($3 == "s") st += $2 } END { print t + 0, st + 0 }' "$STORE_DIR"/s/*.sha 2>/dev/null)
  USE_TOTAL=${1:-0}; USE_STATE=${2:-0}
  case "$USE_TOTAL$USE_STATE" in *[!0-9]*|'') USE_TOTAL=0; USE_STATE=0 ;; esac
  VERS_VALID=0
  return 0
}

# The versions, oldest first, states first: "rank counter id size name" lines in VERS. Built only when room must be made.
build_versions() {
  local size name id ctr kd
  VERS=()
  declare -A kind_of_id=()
  for k in "${!IDX[@]}"; do set -- ${IDX[$k]}; kind_of_id[$1]=${6:-i}; done
  while IFS=$'\t' read -r size name; do
    case "$name" in *.save) ;; *) continue ;; esac
    case "${name:0:6}${name:7:9}" in *[!0-9]*|'') continue ;; esac
    case "$size" in *[!0-9]*|'') continue ;; esac
    id=$((10#${name:0:6})); ctr=$((10#${name:7:9}))
    kd=${kind_of_id[$id]:-i}
    if [ "$kd" = s ]; then VERS+=("0 $ctr $id $size $name"); else VERS+=("1 $ctr $id $size $name"); fi
  done < <(find "$STORE_DIR/s" -maxdepth 1 -name '*.save' -printf '%s\t%f\n' 2>/dev/null)
  if [ "${#VERS[@]}" -gt 0 ]; then mapfile -t VERS < <(printf '%s\n' "${VERS[@]}" | LC_ALL=C sort -k1,1n -k2,2n); fi
  VERS_VALID=1
  return 0
}

# Makes room for one new version of `kind` (s or i) of `size` bytes, by dropping old versions: states first, then the
# oldest extra versions of other saves. The last version of every save is never dropped. Returns 1 when there is no room.
make_room() { # kind size
  local kind="$1" size="$2" line rank ctr id sz name gone=""
  local -a keep=()
  declare -A last=()
  # The common case first: room is there, and nothing is listed or sorted.
  if [ $(( USE_TOTAL + size )) -le "$SAVE_LIMIT_BYTES" ] && { [ "$kind" != s ] || [ $(( USE_STATE + size )) -le "$SAVE_STATE_LIMIT_BYTES" ]; } && [ $(( FREE_BYTES - size )) -ge "$RESERVE_BYTES" ]; then
    return 0
  fi
  fits() {
    [ $(( USE_TOTAL + size )) -le "$SAVE_LIMIT_BYTES" ] || return 1
    [ "$kind" = s ] && [ $(( USE_STATE + size )) -gt "$SAVE_STATE_LIMIT_BYTES" ] && return 1
    [ $(( FREE_BYTES - size )) -ge "$RESERVE_BYTES" ] || return 1
    return 0
  }
  [ "$VERS_VALID" = 1 ] || build_versions
  for line in "${VERS[@]}"; do
    [ -n "$line" ] || continue
    set -- $line
    last[$3]=$(( $2 > ${last[$3]:-0} ? $2 : ${last[$3]:-0} ))
  done
  for line in "${VERS[@]}"; do
    set -- $line; rank=$1; ctr=$2; id=$3; sz=$4; name=$5
    # Never the last version of a save.
    [ "$ctr" -eq "${last[$id]}" ] && continue
    rm -f -- "$STORE_DIR/s/$name" "$STORE_DIR/s/${name%.save}.sha" || continue
    USE_TOTAL=$(( USE_TOTAL - sz )); FREE_BYTES=$(( FREE_BYTES + sz ))
    [ "$rank" = 0 ] && USE_STATE=$(( USE_STATE - sz ))
    gone="$gone $name "
    if fits; then break; fi
  done
  for line in "${VERS[@]}"; do
    [ -n "$line" ] || continue
    set -- $line
    case "$gone" in *" $5 "*) continue ;; esac
    keep+=("$line")
  done
  VERS=("${keep[@]}")
  fits
}

# Writes the one status line the desktop shows, through a temporary name.
write_save_status() {
  local f="$STORE_DIR/status.txt" tmp="$STORE_DIR/status.txt.tmp"
  printf 'checked %s of %s saves; copied %s; not copied: %s too big, %s empty, %s no room, %s could not be read, %s could not be written%s\n' \
    "$SC_CHECKED" "$SC_OF" "$SC_COPIED" "$SC_TOO_BIG" "$SC_EMPTY" "$SC_NO_ROOM" "$SC_READ" "$SC_WRITE" "$([ "$SC_STOPPED" = 1 ] && printf '; stopped at the time limit, the rest on the next run')" > "$tmp" \
    && mv -f -- "$tmp" "$f" 2>/dev/null || rm -f -- "$tmp"
}

# One pass over the saves of one games folder (src), keeping copies in the store on folder dst.
# Every save is compared with the index on every pass: its size and time. A save whose size and time both match the
# last one seen is skipped. Any other difference is checked against the last copy's bytes, so a clock that went back,
# or was corrected, never hides a change. Only save names reach bash (find filters them).
# The saves one pass looks at, into SEL: all of them for a full pass; for a short pass, the next SAVE_SHORT_BATCH in turn
# (a cursor in the store). Sorted by path, so the turn is the same on every start.
pick_saves() { # base store src mode
  local n start i count c cursor_file
  local -a ALL=()
  mapfile -d '' -t ALL < <(find "$1" -mindepth 2 -maxdepth 8 \( -path "$1/tools" -o -path "$1/themes" -o -path "$1/bios" -o -path "$1/rk3326-studio" \) -prune -o -type f \( "${FIND_ARGS[@]}" \) -printf '%p\t%s\t%T@\0' 2>/dev/null | LC_ALL=C sort -z)
  n=${#ALL[@]}
  SEL=()
  [ "$n" -gt 0 ] || return 0
  if [ "$4" = short ]; then
    cursor_file="$2/cursor-$3.txt"; c=0
    [ -f "$cursor_file" ] && [ ! -L "$cursor_file" ] && read -r c < "$cursor_file"
    case "$c" in ''|*[!0-9]*) c=0 ;; esac
    start=$(( c % n )); count=$SAVE_SHORT_BATCH; [ "$count" -le "$n" ] || count=$n
    for (( i = 0; i < count; i++ )); do SEL+=("${ALL[$(( (start + i) % n ))]}"); done
    printf '%s\n' $(( (start + count) % n )) > "$cursor_file.tmp" && mv -f -- "$cursor_file.tmp" "$cursor_file" 2>/dev/null
    SC_CHECKED=$count; SC_OF=$n
  else
    SEL=("${ALL[@]}")
    SC_CHECKED=$n; SC_OF=$n
  fi
  return 0
}

copy_pass() { # src dst mode
  local src="$1" dst="$2" mode="${3:-full}" base store rec size mtime path rel name key cur id ss sm lc lb kd dirty=0 rest
  local start_marker
  base="$FS/$src"
  store="$FS/$dst/rk3326-studio/$SAVE_STORE_NAME"
  [ -d "$base" ] && [ ! -L "$base" ] || return 0
  [ -L "$FS/$dst/rk3326-studio" ] && return 0
  mkdir -p -- "$store/s" 2>/dev/null || return 0
  for rec in "$store/s/"*.tmp; do [ -f "$rec" ] && rm -f -- "$rec"; done
  STORE_DIR=$store
  # Test hook only (FS set): small room, "total state" in bytes, so the room rules can be shown with small files.
  if [ -n "$FS" ] && [ -n "${RK3326_SAVECOPY_TEST_LIMITS:-}" ]; then read -r SAVE_LIMIT_BYTES SAVE_STATE_LIMIT_BYTES <<< "$RK3326_SAVECOPY_TEST_LIMITS"; fi
  SC_COPIED=0 SC_TOO_BIG=0 SC_EMPTY=0 SC_NO_ROOM=0 SC_READ=0 SC_WRITE=0 SC_STOPPED=0 SC_CHECKED=0 SC_OF=0
  # Unfinished bring-backs (a stop left "<name>.rk3326-tmp") from before this start are removed: they are ours and never
  # a save. The marker is made first, so a file written by a bring-back during this pass is never removed.
  start_marker="$store/pass.start"
  : > "$start_marker" 2>/dev/null
  while IFS= read -r -d '' rec; do
    rm -f -- "$rec"
  done < <(find "$base" -mindepth 2 -maxdepth 8 \( -path "$base/tools" -o -path "$base/themes" -o -path "$base/bios" -o -path "$base/rk3326-studio" \) -prune -o -type f -name '*.rk3326-tmp' ! -newer "$start_marker" -print0 2>/dev/null)
  index_read "$store"
  store_space "$store"
  store_usage
  pick_saves "$base" "$store" "$src" "$mode"
  SECONDS=0
  for rec in "${SEL[@]}"; do
    [ "$SECONDS" -lt "$SAVE_TIME_LIMIT" ] || { SC_STOPPED=1; break; }
    mtime=${rec##*$'\t'}; rest=${rec%$'\t'*}; size=${rest##*$'\t'}; path=${rest%$'\t'*}
    norm_mtime "$mtime"; mtime=$MT_OUT
    case "$size$mtime" in *[!0-9]*|'') continue ;; esac
    [ "${path:0:$(( ${#base} + 1 ))}" = "$base/" ] || continue
    rel=${path#"$base"/}
    name=${path##*/}
    [ -f "$path" ] && [ ! -L "$path" ] || continue
    [ "$size" -le "$SAVE_MAX_BYTES" ] || { SC_TOO_BIG=$((SC_TOO_BIG + 1)); continue; }
    hex_of "$rel"; key=$HEX_OUT
    cur=${IDX["$src/$key"]:-}
    if [ -n "$cur" ]; then
      set -- $cur; id=$1 ss=$2 sm=$3 lc=$4 lb=$5
      if [ "$ss" = "$size" ] && [ "$sm" = "$mtime" ]; then continue; fi
    else
      id=$IDX_NEXT_ID; IDX_NEXT_ID=$((id + 1)); lc=0; lb=0
    fi
    kd=$(kind_of_name "$name")
    if [ "$size" -eq 0 ]; then SC_EMPTY=$((SC_EMPTY + 1)); continue; fi
    # Same bytes as the last copy, whatever the time says: only the seen time and size move on.
    if [ "$lc" -gt 0 ] && [ "$lb" = "$size" ] && cmp -s -- "$path" "$(version_path "$id" "$lc")"; then
      IDX["$src/$key"]="$id $size $mtime $lc $lb $kd"
      dirty=1
      continue
    fi
    if ! make_room "$kd" "$size"; then SC_NO_ROOM=$((SC_NO_ROOM + 1)); continue; fi
    LAST_FAIL=""
    store_version "$src" "$key" "$id" "$path" "$size" "$mtime" "$kd"
    if [ "$NEW_OK" = 1 ]; then
      SC_COPIED=$((SC_COPIED + 1)); dirty=1
      # The new version is counted in the usage; a version that was pruned for its save is counted out again.
      if [ "$PRUNED" = 1 ]; then store_usage; else
        USE_TOTAL=$(( USE_TOTAL + size )); [ "$kd" = s ] && USE_STATE=$(( USE_STATE + size ))
        if [ "$VERS_VALID" = 1 ]; then
          if [ "$kd" = s ]; then VERS+=("0 $NEW_CTR $id $size $(version_name "$id" "$NEW_CTR")"); else VERS+=("1 $NEW_CTR $id $size $(version_name "$id" "$NEW_CTR")"); fi
        fi
      fi
      FREE_BYTES=$(( FREE_BYTES - size ))
      [ $(( SC_COPIED % 50 )) -eq 0 ] && index_write
    else
      case "$LAST_FAIL" in
        read) SC_READ=$((SC_READ + 1)) ;;
        *) SC_WRITE=$((SC_WRITE + 1)) ;;
      esac
    fi
  done
  if [ "$dirty" = 1 ]; then index_write; save_crash indexed; fi
  write_save_status
  return 0
}

# Copies the saves that changed on each games folder. Runs at the end of a game (in the background, with a time limit)
# and in the after stage. Does nothing unless the settings ask for copies, or for their removal.
copy_saves() { # full|short: the game-end pass is full; a start checks a batch in turn (see pick_saves)
  local other="" lock mode="${1:-full}"
  if grep -qx 'saveCopiesRemove=1' "$SETTINGS" 2>/dev/null && ! grep -qx 'saveCopies=1' "$SETTINGS" 2>/dev/null; then
    save_copies_remove
    return 0
  fi
  grep -qx 'saveCopies=1' "$SETTINGS" 2>/dev/null || return 0
  [ -f "$SETTINGS" ] && [ ! -L "$SETTINGS" ] || return 0
  mkdir -p -- "$FS/dev/shm/rk3326-studio" 2>/dev/null
  if command -v flock >/dev/null 2>&1; then
    exec 8>"$FS/dev/shm/rk3326-studio/save-copies.lock" || return 0
    flock -n 8 || return 0
  fi
  other=$(other_games_root) || other=""
  save_re_build
  if [ -n "$other" ]; then
    copy_pass "$HOME_NAME" "$other" "$mode"
    copy_pass "$other" "$HOME_NAME" "$mode"
  else
    copy_pass "$HOME_NAME" "$HOME_NAME" "$mode"
  fi
  return 0
}

# The versions of every save on both games folders, for the restore screen and the desktop app. One line each:
#   store<TAB>source root<TAB>keyhex<TAB>id<TAB>counter<TAB>bytes<TAB>file time (seconds, the clock may be wrong)
save_list() {
  local t dir k id ctr bytes mt root key f name a b
  local -A owner=()
  for t in roms roms2; do
    dir="$FS/$t/rk3326-studio/$SAVE_STORE_NAME"
    [ -d "$dir" ] && [ ! -L "$dir" ] || continue
    index_read "$dir"
    owner=()
    for k in "${!IDX[@]}"; do
      read -r id _ _ _ _ <<< "${IDX[$k]}"
      owner[$id]="${k%%/*}"$'\t'"${k#*/}"
    done
    while IFS=$'\t' read -r name bytes mt; do
      case "$name" in *.save) ;; *) continue ;; esac
      a=${name%%-*}; b=${name#*-}; b=${b%.save}
      case "$a$b" in *[!0-9]*|'') continue ;; esac
      [ -n "${owner[$((10#$a))]:-}" ] || continue
      printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$t" "${owner[$((10#$a))]%%$'\t'*}" "${owner[$((10#$a))]#*$'\t'}" "$((10#$a))" "$((10#$b))" "$bytes" "${mt%%.*}"
    done < <(find "$dir/s" -maxdepth 1 -name '*.save' -printf '%f\t%s\t%T@\n' 2>/dev/null)
  done
  return 0
}

# Puts one version back over the save it came from. The save there now is kept first, as a version of its own, so
# nothing is lost. Prints "restored" or "not restored". Nothing is written unless the copy has been checked.
restore_copy() { # store, id, counter
  local t="$1" id="$2" ctr="$3" dir src k root key rel dest parent found="" tmp size mtime line cur lc lb recf want have
  case "$t" in roms|roms2) ;; *) echo "not restored"; return 1 ;; esac
  case "$id$ctr" in *[!0-9]*|'') echo "not restored"; return 1 ;; esac
  dir="$FS/$t/rk3326-studio/$SAVE_STORE_NAME"
  [ -d "$dir" ] && [ ! -L "$dir" ] || { echo "not restored"; return 1; }
  index_read "$dir"
  for k in "${!IDX[@]}"; do
    read -r line _ _ _ _ <<< "${IDX[$k]}"
    if [ "$((10#$line))" = "$((10#$id))" ]; then found="$k"; fi
  done
  [ -n "$found" ] || { echo "not restored"; return 1; }
  root=${found%%/*}
  key=${found#*/}
  rel=$(unhex "$key") || { echo "not restored"; return 1; }
  case "/$rel/" in *'//'*|*'/../'*|*'/./'*) echo "not restored"; return 1 ;; esac
  case "$rel" in ''|/*) echo "not restored"; return 1 ;; esac
  dest="$FS/$root/$rel"
  parent="${dest%/*}"
  [ -d "$parent" ] && [ ! -L "$parent" ] || { echo "not restored"; return 1; }
  [ -L "$dest" ] && { echo "not restored"; return 1; }
  src=$(version_path "$((10#$id))" "$((10#$ctr))")
  [ -f "$src" ] && [ ! -L "$src" ] || { echo "not restored"; return 1; }
  # Only a copy that matches its record goes back. A copy with no record, or a damaged one, is left alone.
  recf="${src%.save}.sha"
  [ -f "$recf" ] && [ ! -L "$recf" ] || { echo "no record"; echo "not restored"; return 1; }
  read -r want _ < "$recf"
  have=$(sha256sum -- "$src" 2>/dev/null | cut -d' ' -f1)
  [ -n "$want" ] && [ "$have" = "$want" ] || { echo "damaged"; echo "not restored"; return 1; }
  tmp="$dest.rk3326-tmp"
  rm -f -- "$tmp"
  cp -- "$src" "$tmp" 2>/dev/null && sync -- "$tmp" 2>/dev/null && cmp -s -- "$src" "$tmp" || { rm -f -- "$tmp"; echo "not restored"; return 1; }
  if [ -f "$dest" ] && [ -s "$dest" ]; then
    read -r size mtime < <(find "$dest" -maxdepth 0 -printf '%s %T@\n' 2>/dev/null)
    norm_mtime "$mtime"; mtime=$MT_OUT
    case "$size$mtime" in *[!0-9]*|'') rm -f -- "$tmp"; echo "not restored"; return 1 ;; esac
    index_read "$dir"
    # The save there now is kept, unless it is already the newest version.
    cur=${IDX["$root/$key"]:-}
    lc=0; lb=-1
    [ -n "$cur" ] && read -r _ _ _ lc lb _ <<< "$cur"
    if ! { [ "$lc" -gt 0 ] && [ "$lb" = "$size" ] && cmp -s -- "$dest" "$(version_path "$((10#$id))" "$lc")"; }; then
      store_version "$root" "$key" "$((10#$id))" "$dest" "$size" "$mtime" "$(kind_of_name "${dest##*/}")"
      if [ "$NEW_OK" != 1 ]; then rm -f -- "$tmp"; echo "not restored"; return 1; fi
      index_write
      save_crash restore-kept
    fi
  fi
  if mv -f -- "$tmp" "$dest" 2>/dev/null; then save_crash restore-renamed; echo "restored"; return 0; fi
  rm -f -- "$tmp"
  echo "not restored"
  return 1
}

# ---- The two start stages ----

before_stage() {
  # A request is used up the moment it is read, so a failure cannot make it run again. The clear itself runs last,
  # after everything else, so a slow library cannot hold up the settings. It writes whole files only.
  local clear_pending=0 dup_pending=0
  if [ -f "$LAST_PLAYED_REQUEST" ]; then
    rm -f -- "$LAST_PLAYED_REQUEST"
    clear_pending=1
  fi
  write_effect_list
  # Put-away requests and the record are read before EmulationStation starts (they are kept until they are done).
  if [ -f "$DUP_REQUEST" ] || [ -f "$DUP_PUT" ]; then dup_pending=1; fi
  load_settings || { [ "$dup_pending" = 1 ] && run_duplicates; [ "$clear_pending" = 1 ] && run_clear; return 0; }
  stage_stop before:settings
  switch_dark_os_volume
  stage_stop before:volume
  apply_emulator_settings
  stage_stop before:emulators
  write_console_report
  apply_console_cores
  stage_stop before:cores
  apply_ui_mode
  stage_stop before:ui-mode
  apply_console_menu
  stage_stop before:console-menu
  apply_core_overrides
  stage_stop before:overrides
  apply_button_layouts
  stage_stop before:button-layouts
  apply_borders
  stage_stop before:borders
  apply_timezone
  stage_stop before:timezone
  apply_clock
  stage_stop before:clock
  apply_theme
  local theme="" use_pictures=0
  theme=$(theme_in_use)
  stage_stop before:theme

  if [ -n "$theme" ] && [ "$BACKGROUNDS" != off ] && [ -n "$(pictures | head -n 1)" ] && [ -n "$(places_for "$theme" | head -n 1)" ]; then
    use_pictures=1
    restore_matching 'theme:*' "theme:$theme"
    apply_backgrounds "$theme"
  else
    restore_matching 'theme:*'
  fi
  stage_stop before:backgrounds

  if [ "$SCREENSAVER" = 1 ] && [ "$use_pictures" = 1 ]; then
    apply_screensaver
  else
    restore_matching screensaver
  fi
  stage_stop before:screensaver

  if [ "$RECORD" = 1 ]; then
    apply_record
  else
    restore_matching retroarch
  fi
  stage_stop before:record

  apply_collections
  stage_stop before:collections
  write_status "$theme"
  stage_stop before:status
  [ "$dup_pending" = 1 ] && run_duplicates
  stage_stop before:duplicates
  [ "$clear_pending" = 1 ] && run_clear
  stage_stop before:clear
  return 0
}

after_stage() {
  if load_settings && [ -n "$VOLUME" ]; then
    sleep 2
    set_volume "$VOLUME"
  fi
  # The brightness is set after the volume. Only when the settings were read: an unreadable card changes nothing.
  if load_settings; then
    if [ -n "$BRIGHT" ]; then set_brightness "$BRIGHT"; else brightness_back; fi
  fi
  stage_stop after:volume
  # After the volume, so it never waits for these. The unit's time limit covers the longest run of all three.
  probe_wifi
  stage_stop after:wifi
  probe_emulators
  apply_ssh
  stage_stop after:ssh
  retro_stage
  stage_stop after:retroachievements
  # Last, so a slow copy can never hold up the volume, the Wi-Fi check or SSH. It runs this script again, time-limited.
  timeout "$SAVE_TIME_LIMIT" "$0" copy-saves short >/dev/null 2>&1 || true
  stage_stop after:save-copies
  return 0
}

# ---- RetroAchievements login (issue #37) ----
#
# The desktop app writes retroachievements-request.txt on the games card: "format=1", then "wish=off" (two lines) or
# "wish=on" with "username=" and "password=" (four lines). At each start, after the volume, this stage writes the three
# lines (enable, username, password) into each RetroArch settings file that has them, or puts the old lines back for
# "off". Every change is journalled first, under the group retroach:on, and a file is swapped in whole, so a stop at any
# step leaves each file whole. Nothing is added to a file that lacks one of the three lines.
#
# The old password is never kept. The journal lives on the Linux partition, which is on the same card, so a copy there
# would be a readable password too. When there was a password, the journal keeps an empty password line instead and the
# handheld writes a note; "off" puts that empty line back. The new password is still plain text in RetroArch's file,
# because RetroArch reads it from there; the desktop page says so.
#
# The request is removed after every run that reads it, whatever the outcome, so the password lies on the games card only
# until the handheld has started once. While RetroArch runs, the request waits for the next start. Nothing here prints
# a username or password: notes say only which file and which step.
RETRO_REQUEST="$CARD/retroachievements-request.txt"
RETRO_GROUP="retroach:on"
RETRO_LIMIT=1024
RETRO_USER=""
RETRO_PASS=""
RETRO_WISH=""

# Test only: RK3326_RETRO_TEST_CRASH=<step> stops the stage at a named step, as a power cut would. Honoured only with a test root.
retro_crash() {
  if [ -n "$FS" ] && [ "${RK3326_RETRO_TEST_CRASH:-}" = "$1" ]; then exit 137; fi
  return 0
}

retro_note() { # text (never a value from the request)
  mkdir -p "$CARD" 2>/dev/null
  printf '%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "RetroAchievements: $1" >> "$CARD/handheld-changes.txt"
}

# Reads the request into RETRO_WISH, RETRO_USER and RETRO_PASS. Returns 1 when there is no request, 2 when it is not
# exactly the shape the desktop app writes (nothing is used then), 0 when it is good. Values are never printed.
retro_read_request() {
  local size user pass wish
  local -a rl=()
  local LC_ALL=C
  RETRO_WISH=""; RETRO_USER=""; RETRO_PASS=""
  [ -f "$RETRO_REQUEST" ] && [ ! -L "$RETRO_REQUEST" ] || return 1
  size=$(wc -c < "$RETRO_REQUEST" | tr -d ' ') || return 2
  case "$size" in ''|*[!0-9]*) return 2 ;; esac
  [ "$size" -le "$RETRO_LIMIT" ] || return 2
  [ "$(tail -c 1 -- "$RETRO_REQUEST" | wc -l | tr -d ' ')" = 1 ] || return 2
  mapfile -t rl < "$RETRO_REQUEST"
  [ "${rl[0]}" = "format=1" ] || return 2
  case "${rl[1]}" in
    wish=off) [ "${#rl[@]}" = 2 ] || return 2; RETRO_WISH=off; return 0 ;;
    wish=on) ;;
    *) return 2 ;;
  esac
  [ "${#rl[@]}" = 4 ] || return 2
  user=${rl[2]}; pass=${rl[3]}
  case "$user" in username=*) user=${user#username=} ;; *) return 2 ;; esac
  case "$pass" in password=*) pass=${pass#password=} ;; *) return 2 ;; esac
  # A RetroAchievements name: letters, digits, dot, dash and underscore. A password: printable ASCII, no quote or backslash,
  # 1 to 256 characters, so it can sit inside the quotes of RetroArch's line unchanged.
  case "$user" in ''|[!A-Za-z0-9]*|*[!A-Za-z0-9_.-]*) return 2 ;; esac
  [ "${#user}" -le 40 ] || return 2
  case "$pass" in ''|*[!' '-'~']*|*'"'*|*\\*) return 2 ;; esac
  [ "${#pass}" -le 256 ] || return 2
  RETRO_WISH=on; RETRO_USER=$user; RETRO_PASS=$pass
  return 0
}

# True when the file has all three lines. Nothing is added to a file that lacks one.
retro_lines_there() { # file
  [ -n "$(key_line "$1" cheevos_enable ra)" ] && [ -n "$(key_line "$1" cheevos_username ra)" ] && [ -n "$(key_line "$1" cheevos_password ra)" ]
}

# Sets one line in one RetroArch file, journalling the old line first (never a password, see above).
retro_set_line() { # file key new-line
  local f="$1" key="$2" new="$3" old
  old=$(key_line "$f" "$key" ra)
  [ -n "$old" ] || return 1
  [ "$old" = "$new" ] && return 0
  if ! entry_exists "$RETRO_GROUP" key "$f" "$key"; then
    if [ "$key" = cheevos_password ] && [ "$old" != 'cheevos_password = ""' ]; then
      journal key "$RETRO_GROUP" "$f" "$key" ra 'cheevos_password = ""' || return 1
      retro_note "the old password in ${f#"$FS"} was not kept, so it cannot be put back. Type it again in RetroArch if you need it."
    else
      journal key "$RETRO_GROUP" "$f" "$key" ra "$old" || return 1
    fi
  fi
  retro_crash "journal-$key"
  swap_key "$f" "$key" ra "$new" || return 1
  retro_crash "swapped-$key"
}

retro_apply_on() {
  local f done_count=0
  for f in "${RETROARCH_CFGS[@]}"; do
    if [ ! -f "$f" ] || [ -L "$f" ]; then
      retro_note "${f#"$FS"} is missing or is a link, so nothing was changed in it."
      continue
    fi
    if ! retro_lines_there "$f"; then
      retro_note "${f#"$FS"} has no RetroAchievements lines, so none were added. Turn it on in RetroArch instead."
      continue
    fi
    if retro_set_line "$f" cheevos_enable 'cheevos_enable = "true"' &&
       retro_set_line "$f" cheevos_username "cheevos_username = \"$RETRO_USER\"" &&
       retro_set_line "$f" cheevos_password "cheevos_password = \"$RETRO_PASS\""; then
      done_count=$((done_count + 1))
    else
      retro_note "could not be set in ${f#"$FS"}. That file is left as it was."
    fi
  done
  retro_note "turned on in $done_count of ${#RETROARCH_CFGS[@]} RetroArch settings files."
}

# The request is used once. It is removed in every case that reads it, so the password does not stay on the card.
retro_stage() {
  local rc
  retro_read_request; rc=$?
  [ "$rc" = 1 ] && return 0
  if [ "$rc" = 2 ]; then
    rm -f -- "$RETRO_REQUEST"
    retro_note "the request was not in the form the app writes, so nothing was changed."
    return 0
  fi
  if pgrep -x retroarch >/dev/null 2>&1 || pgrep -x retroarch32 >/dev/null 2>&1; then
    retro_note "RetroArch is running, so the request waits for the next start."
    return 0
  fi
  if [ "$RETRO_WISH" = off ]; then
    restore_matching "$RETRO_GROUP"
    retro_note "turned off, and the old lines are back."
  else
    retro_apply_on
  fi
  rm -f -- "$RETRO_REQUEST"
  return 0
}

# ---- Putting copies away and bringing them back (asked for from Find duplicates; made here, before EmulationStation) ----
#
# The request (duplicates-request.txt) has lines: put or back, root (home or other), folder, file. The record of what
# this stage hid is duplicates-put-away.tsv: a header, then "P" lines (root, folder, file, time). A game is hidden by the
# gamelist tag <hidden>true</hidden>. Only a game that was not hidden before is recorded, so bringing back takes off
# only what this stage put on. For each folder: new record lines are written first, then the gamelist (copied first,
# checked, renamed over), then a brought-back game leaves the record, then the request is rewritten. A stop at any
# point is safe: the next start drops a record line whose game is not hidden, and the request is used again.
DUP_REQUEST="$CARD/duplicates-request.txt"
DUP_PUT="$CARD/duplicates-put-away.tsv"
DUP_BACKUP="$CARD/duplicates-backup"
DUP_TIME_LIMIT=20

# Test only: RK3326_STUDIO_TEST_STOP=<step> ends the run right after that step, as a power cut would. Honoured only with
# a test root, so it never does anything on a handheld. The stage functions (before:..., after:...) name each step too.
stage_stop() { # step
  [ -n "${RK3326_STUDIO_TEST_ROOT:-}" ] && [ "${RK3326_STUDIO_TEST_STOP:-}" = "$1" ] && exit 99
  return 0
}
dup_stop_at() { # step
  [ -n "${RK3326_STUDIO_TEST_ROOT:-}" ] && [ "${RK3326_STUDIO_TEST_STOP:-}" = "$1" ] && exit 99
  return 0
}

# The games folder for a root name: "home" or "other". Fails when the folder is not there.
dup_dir() { # root
  local o
  case "$1" in
    home) printf '%s' "$FS$ROMS_ROOT" ;;
    other) o=$(other_games_root) && printf '%s' "$FS/$o" || return 1 ;;
    *) return 1 ;;
  esac
}

# A request line is used only when its parts are plain: a known root, and a folder and a file that are each one name.
dup_plain() { # root folder file
  case "$1" in home|other) ;; *) return 1 ;; esac
  case "$2" in ''|.|..|.*|*/*) return 1 ;; esac
  case "$3" in ''|.|..|.*|*/*) return 1 ;; esac
  return 0
}

# Is there a save beside this game? Yes (0) also when the folder cannot be read: a copy is then never put away.
dup_has_save() { # folder file
  local names
  names=$(find "$1" -mindepth 1 -maxdepth 1 -type f -printf '%f\n' 2>/dev/null) || return 0
  printf '%s\n' "$names" | DUP_FILE="$2" awk "$DUP_TABLES_AWK"$'\n'"$DUP_SAVE_AWK"
}

# The save rule as the desktop has it: a save file whose name starts with the game's stem and "." or "_".
DUP_SAVE_AWK='
BEGIN { g = tolower(ENVIRON["DUP_FILE"]); stem = g; if (match(g, /\.[^.]*$/) && RSTART > 1) stem = substr(g, 1, RSTART - 1); found = 0 }
{ s = tolower($0); if (isSaveName(s) && (index(s, stem ".") == 1 || index(s, stem "_") == 1)) found = 1 }
END { exit found ? 0 : 1 }'

# Changes the gamelist entries named in the operations file (lines: put or back, a tab, the file name). Writes the new
# gamelist to stdout, one line per matched entry (name, hidden before: 0 or 1) to DUP_REPORT, and the number of changed
# entries to DUP_CHANGES. Each <game> block is kept exactly, except the hidden tag.
DUP_EDIT_AWK='
function unxml(s) {
  gsub(/&lt;/, "<", s); gsub(/&gt;/, ">", s); gsub(/&quot;/, "\"", s); gsub(/&apos;/, "\047", s); gsub(/&amp;/, "\\&", s)
  return s
}
# The tag goes in before the last white space of the block, so taking it off gives back the same text.
function hide(rec,   t, tail) {
  t = rec; tail = ""
  if (match(t, /[ \t\r\n]+$/)) { tail = substr(t, RSTART); t = substr(t, 1, RSTART - 1) }
  return t "\n\t\t<hidden>true</hidden>" tail
}
function show(rec) {
  gsub(/\n[ \t\r]*<hidden>true<\/hidden>/, "", rec)
  gsub(/<hidden>true<\/hidden>/, "", rec)
  return rec
}
function emit(rec,   p, out, hid, op) {
  out = rec
  if (match(rec, /<path>[^<]*<\/path>/)) {
    p = unxml(substr(rec, RSTART + 6, RLENGTH - 13)); sub(/^\.\//, "", p)
    if (p in want) {
      hid = (index(rec, "<hidden>true</hidden>") > 0) ? 1 : 0
      printf "%s\t%d\n", p, hid > ENVIRON["DUP_REPORT"]
      op = want[p]
      if (op == "put" && !hid) { out = hide(rec); changed++ }
      else if (op == "back" && hid) { out = show(rec); changed++ }
    }
  }
  printf "%s", out
}
BEGIN {
  # The operations are read first, with the normal line separator; the gamelist is then read by blocks.
  while ((getline line < ENVIRON["DUP_OPS"]) > 0) { n = split(line, a, "\t"); if (n == 2) want[a[2]] = a[1] }
  close(ENVIRON["DUP_OPS"])
  RS = "</game>"; ORS = ""; changed = 0
}
NR > 1 { emit(pending); printf "</game>" }
{ pending = $0 }
END { if (NR > 0) emit(pending); print changed + 0 > ENVIRON["DUP_CHANGES"] }'

# The names of the hidden games in one gamelist, one per line.
DUP_HIDDEN_AWK='
function unxml(s) {
  gsub(/&lt;/, "<", s); gsub(/&gt;/, ">", s); gsub(/&quot;/, "\"", s); gsub(/&apos;/, "\047", s); gsub(/&amp;/, "\\&", s)
  return s
}
BEGIN { RS = "</game>" }
match($0, /<path>[^<]*<\/path>/) && index($0, "<hidden>true</hidden>") > 0 {
  p = unxml(substr($0, RSTART + 6, RLENGTH - 13)); sub(/^\.\//, "", p); print p
}'

# Writes the record from a file of P lines: a header, then the lines. Whole file, by a rename.
dup_record_write() { # lines-file
  local tmp="$DUP_PUT.tmp"
  mkdir -p -- "$CARD" 2>/dev/null || return 1
  { printf 'H\trk3326-studio-put-away\t1\n'; cat -- "$1"; } > "$tmp" && flush "$tmp" && mv -f -- "$tmp" "$DUP_PUT" || { rm -f -- "$tmp"; return 1; }
}

# The P lines of the record, into the file $1 (empty when there is no record).
dup_record_lines() { # out-file
  : > "$1"
  [ -f "$DUP_PUT" ] && [ ! -L "$DUP_PUT" ] || return 0
  awk -F'\t' '$1 == "P" && NF >= 5' "$DUP_PUT" > "$1" 2>/dev/null
  return 0
}

# At each start: a record line stays only while its game is still hidden in its gamelist. A line whose folder is not
# there now is kept, to be checked when the folder is.
dup_record_check() {
  local keep="$STATE/dup-keep.txt" all="$STATE/dup-all.txt" hidden="$STATE/dup-hidden.txt" kind root folder file when dir gl cache="" changed=0
  mkdir -p -- "$STATE" 2>/dev/null || return 0
  dup_record_lines "$all"
  [ -s "$all" ] || { rm -f -- "$all" "$keep" "$hidden"; return 0; }
  : > "$keep"
  while IFS=$'\t' read -r kind root folder file when; do
    if ! dup_plain "$root" "$folder" "$file"; then changed=1; continue; fi
    if ! dir=$(dup_dir "$root"); then printf 'P\t%s\t%s\t%s\t%s\n' "$root" "$folder" "$file" "$when" >> "$keep"; continue; fi
    gl="$dir/$folder/gamelist.xml"
    if [ "$gl" != "$cache" ]; then
      cache="$gl"
      if [ -f "$gl" ] && [ ! -L "$gl" ]; then awk "$DUP_HIDDEN_AWK" "$gl" > "$hidden" 2>/dev/null; else : > "$hidden"; fi
    fi
    if grep -Fxq -- "$file" "$hidden"; then
      printf 'P\t%s\t%s\t%s\t%s\n' "$root" "$folder" "$file" "$when" >> "$keep"
    else
      changed=1
    fi
  done < "$all"
  if [ "$changed" = 1 ]; then dup_record_write "$keep"; fi
  rm -f -- "$all" "$keep" "$hidden"
  return 0
}

# Removes the record lines of the folder's "back" requests (the games are no longer put away). Args: root, folder, ops.
dup_drop_backs() {
  local record="$STATE/dup-record.txt" back="$STATE/dup-back.txt"
  dup_record_lines "$record"
  awk -F'\t' -v OPS="$3" -v R="$1" -v D="$2" '
    BEGIN { while ((getline l < OPS) > 0) { n = split(l, a, "\t"); if (n == 2 && a[1] == "back") gone[a[2]] = 1 } }
    $1 == "P" && $2 == R && $3 == D && ($4 in gone) { next }
    { print }' "$record" > "$back"
  if ! cmp -s "$back" "$record"; then dup_record_write "$back"; fi
  rm -f -- "$record" "$back"
  return 0
}

# Applies one folder's requests. Args: root, folder, operations file (lines: op, file). Sets DUP_DONE to 1 when the folder
# was looked at (0 when its folder is not there, so its lines stay in the request).
dup_apply_folder() {
  local root="$1" folder="$2" ops="$3" dir gl tmp rep cnt record="$STATE/dup-record.txt"
  local op f changed=0 new_games old_games new_size old_size copy_to prefix stamp n
  local log="$CARD/handheld-changes.txt" now
  DUP_DONE=0
  mkdir -p -- "$STATE" 2>/dev/null || return 0
  dir=$(dup_dir "$root") || return 0
  gl="$dir/$folder/gamelist.xml"
  tmp="$gl.rk3326-tmp"; rep="$STATE/dup-report.txt"; cnt="$STATE/dup-changes.txt"
  rm -f -- "$tmp" "$rep" "$cnt"
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  DUP_DONE=1
  if [ ! -f "$gl" ] || [ -L "$gl" ]; then
    while IFS=$'\t' read -r op f; do
      [ "$op" = put ] && printf '%s\t%s\tnot put away, its folder has no gamelist: %s\n' "$now" "$folder" "$f" >> "$log"
    done < "$ops"
    dup_drop_backs "$root" "$folder" "$ops"
    return 0
  fi
  old_games=$(grep -o '<game>' "$gl" | wc -l | tr -d ' ')
  old_size=$(wc -c < "$gl" | tr -d ' ')
  # A back is only for a game this app put away (a game the user hid is never shown again by this stage).
  dup_record_lines "$record"
  awk -F'\t' -v R="$root" -v D="$folder" -v RECF="$record" '
    BEGIN { while ((getline l < RECF) > 0) { n = split(l, f, "\t"); if (f[1] == "P" && f[2] == R && f[3] == D) mine[f[4]] = 1 } }
    $1 == "put" || ($1 == "back" && ($2 in mine)) { print }' "$ops" > "$ops.mine"
  DUP_OPS="$ops.mine" DUP_REPORT="$rep" DUP_CHANGES="$cnt" awk "$DUP_EDIT_AWK" "$gl" > "$tmp" 2>/dev/null || { rm -f -- "$tmp" "$rep" "$cnt" "$ops.mine"; DUP_DONE=0; return 0; }
  rm -f -- "$ops.mine"
  changed=$(tail -n 1 "$cnt" 2>/dev/null); case "$changed" in ''|*[!0-9]*) changed=0 ;; esac
  # The record lines for this folder's puts that are new: found in the list, and not hidden before.
  dup_record_lines "$record"
  while IFS=$'\t' read -r op f; do
    [ "$op" = put ] || continue
    if ! awk -F'\t' -v F="$f" '$1 == F && $2 == "0" { found = 1 } END { exit !found }' "$rep" 2>/dev/null; then
      printf '%s\t%s\tnot put away, not in its gamelist or already hidden: %s\n' "$now" "$folder" "$f" >> "$log"
      continue
    fi
    grep -Fq -- "$(printf 'P\t%s\t%s\t%s\t' "$root" "$folder" "$f")" "$record" && continue
    printf 'P\t%s\t%s\t%s\t%s\n' "$root" "$folder" "$f" "$now" >> "$record"
  done < "$ops"
  if [ "$changed" -gt 0 ]; then
    new_games=$(grep -o '<game>' "$tmp" | wc -l | tr -d ' ')
    new_size=$(wc -c < "$tmp" | tr -d ' ')
    if [ ! -s "$tmp" ] || [ "$new_games" != "$old_games" ] || [ "$new_size" -eq "$old_size" ]; then
      printf '%s\t%s\tthe list did not check out, so nothing in it was changed\n' "$now" "$folder" >> "$log"
      rm -f -- "$tmp" "$rep" "$cnt"; changed=0
    fi
  fi
  # Step 1: the record gets the new puts first.
  if [ "$changed" -gt 0 ] && [ -s "$record" ]; then dup_record_write "$record" || { rm -f -- "$tmp" "$rep" "$cnt"; return 0; }; fi
  dup_stop_at record
  # Step 2: a copy of the list, then the list, renamed over.
  if [ "$changed" -gt 0 ]; then
    mkdir -p -- "$DUP_BACKUP" || { rm -f -- "$tmp" "$rep" "$cnt"; return 0; }
    prefix=$(printf '%s-%s' "$root" "$folder" | tr -c 'A-Za-z0-9._-' '_')
    stamp=$(date +%Y%m%d-%H%M%S)
    copy_to="$DUP_BACKUP/$prefix.$stamp.xml"; n=2
    while [ -e "$copy_to" ]; do copy_to="$DUP_BACKUP/$prefix.$stamp-$n.xml"; n=$((n + 1)); done
    cp -p -- "$gl" "$copy_to" && flush "$copy_to" && flush "$tmp" || { rm -f -- "$copy_to" "$tmp" "$rep" "$cnt"; return 0; }
    prune_copies "$prefix" "$DUP_BACKUP"
    chown --reference="$gl" -- "$tmp" 2>/dev/null; chmod --reference="$gl" -- "$tmp" 2>/dev/null
    mv -f -- "$tmp" "$gl" || { rm -f -- "$tmp"; return 0; }
    printf '%s\t%s\thid or showed %s games\n' "$now" "$folder" "$changed" >> "$log"
  fi
  rm -f -- "$tmp"
  dup_stop_at gamelist
  # Step 3: a brought-back game leaves the record.
  dup_drop_backs "$root" "$folder" "$ops"
  rm -f -- "$rep" "$cnt"
  return 0
}

# Applies the request. Lines are grouped by folder (in the order they first appear). A folder that is not there stays
# in the request for the next start. The request is rewritten without the lines that were done.
apply_duplicates() {
  local dir ops_dir="$STATE/dup-ops" left="$STATE/dup-left.txt" all="$STATE/dup-all-req.txt" op root folder file key where
  local -a keys=()
  mkdir -p -- "$STATE" 2>/dev/null || return 0
  # Left by a run that was stopped: this run starts its own folder lists.
  rm -rf -- "$ops_dir" "$left" "$all"
  dup_record_check
  [ -f "$DUP_REQUEST" ] && [ ! -L "$DUP_REQUEST" ] || { rm -rf -- "$ops_dir" "$left" "$all"; return 0; }
  mkdir -p -- "$ops_dir" || return 0
  : > "$left"; : > "$all"
  while IFS=$'\t' read -r op root folder file _; do
    case "$op" in put|back) ;; *) continue ;; esac
    dup_plain "$root" "$folder" "$file" || continue
    printf '%s\t%s\t%s\t%s\n' "$op" "$root" "$folder" "$file" >> "$all"
  done < "$DUP_REQUEST"
  while IFS=$'\t' read -r op root folder file; do
    if [ "$op" = put ] && dir=$(dup_dir "$root"); then
      # Only a game that is on the card is put away, and a copy with a save never is (checked again here, as a save may
      # have been made since the screen was used). A folder that is not there is left for the next start.
      if [ ! -f "$dir/$folder/$file" ] || [ -L "$dir/$folder/$file" ]; then
        printf '%s\t%s\tnot put away, no such game on the card: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$folder" "$file" >> "$CARD/handheld-changes.txt"
        continue
      fi
      if dup_has_save "$dir/$folder" "$file"; then
        printf '%s\t%s\tnot put away, it has a save: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$folder" "$file" >> "$CARD/handheld-changes.txt"
        continue
      fi
    fi
    key=$(printf '%s_%s' "$root" "$folder" | tr -c 'A-Za-z0-9._-' '_')
    if [ ! -f "$ops_dir/$key.ops" ]; then keys+=("$key"); printf '%s\t%s\t%s\n' "$root" "$folder" "$key" > "$ops_dir/$key.where"; : > "$ops_dir/$key.ops"; fi
    printf '%s\t%s\n' "$op" "$file" >> "$ops_dir/$key.ops"
  done < "$all"
  for key in "${keys[@]}"; do
    IFS=$'\t' read -r root folder _ < "$ops_dir/$key.where"
    dup_apply_folder "$root" "$folder" "$ops_dir/$key.ops"
    if [ "$DUP_DONE" != 1 ]; then
      awk -F'\t' -v R="$root" -v D="$folder" '$2 == R && $3 == D' "$all" >> "$left"
    fi
  done
  # A line that the checks dropped (a save, a bad line) is done: it is not kept.
  if [ -s "$left" ]; then
    { cat -- "$left"; } > "$DUP_REQUEST.tmp" && flush "$DUP_REQUEST.tmp" && mv -f -- "$DUP_REQUEST.tmp" "$DUP_REQUEST"
  else
    rm -f -- "$DUP_REQUEST"
  fi
  dup_stop_at request
  rm -rf -- "$ops_dir" "$left" "$all"
  return 0
}

# Removing the app: every game this app put away is brought back (its record lines become back requests).
dup_undo_all() {
  local lines="$STATE/dup-undo.txt" root folder file when
  mkdir -p -- "$STATE" 2>/dev/null || return 0
  dup_record_lines "$lines.p"
  [ -s "$lines.p" ] || { rm -f -- "$lines.p"; return 0; }
  while IFS=$'\t' read -r _ root folder file _; do printf 'back\t%s\t%s\t%s\n' "$root" "$folder" "$file"; done < "$lines.p" > "$lines"
  rm -f -- "$lines.p"
  { [ -f "$DUP_REQUEST" ] && cat -- "$DUP_REQUEST"; cat -- "$lines"; } > "$DUP_REQUEST.tmp" && flush "$DUP_REQUEST.tmp" && mv -f -- "$DUP_REQUEST.tmp" "$DUP_REQUEST"
  rm -f -- "$lines"
  apply_duplicates
}

# Runs the record check and the request as their own process with a time limit, after the games card has been waited for.
run_duplicates() {
  wait_for_games_card
  timeout "$DUP_TIME_LIMIT" bash "$0" apply-duplicates
}

case "${1:-}" in
  before) before_stage ;;
  after) after_stage ;;
  undo) restore_matching '*'; dup_undo_all; rm -f -- "$MENU_KID_STARTS" "$MENU_SAFETY"; ssh_after_undo; rm -f -- "$RETRO_REQUEST"; [ -f "$SSH_ANSWER" ] && ssh_write_answer off; clock_remove_line; clock_forget ;;
  clear-last-played) clear_last_played ;;
  emulators) probe_emulators ;;
  copy-saves) copy_saves "${2:-full}" ;;
  save-list) save_list ;;
  save-restore) restore_copy "${2:-}" "${3:-}" "${4:-}" ;;
  save-remove) save_copies_remove ;;
  apply-duplicates) apply_duplicates ;;
  *) say "usage: rk3326-studio-boot before|after|undo|clear-last-played" ;;
esac
exit 0
