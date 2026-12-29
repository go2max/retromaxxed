# RK3326 Studio screen: Status
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# What the app is set to, and when the handheld last started with it. Settings are only shown here: they are changed in
# the desktop app.

setting_of() { # key default
  local v
  v=$(sed -n "s/^$1=\(.*\)$/\1/p" "$SETTINGS" 2>/dev/null | head -n 1 | tr -d '\r')
  [ -n "$v" ] || v=$2
  printf '%s' "$v"
}

# Two short lines: where the settings are, and where the games are. "This card" is the card with Tools.
games_where_lines() {
  local other home_has=0 other_has=0
  if has_console_folder "$FS$ROMS_ROOT"; then home_has=1; fi
  other=$(other_games_root) && other_has=1
  printf '%s\n' "Settings: this card, with Tools"
  if [ "$home_has" = 1 ] && [ "$other_has" = 1 ]; then printf '%s\n' "Games: this card and the second card"
  elif [ "$other_has" = 1 ]; then printf '%s\n' "Games: second card only"
  elif [ "$home_has" = 1 ]; then printf '%s\n' "Games: this card only"
  else printf '%s\n' "Games: no games folder found"; fi
}

# "This computer may connect" (issue #32). Read only from the answer file, after strict checks: six exact lines, state
# on, an IPv4 address, a port, a SHA256 fingerprint, a day. Anything odd, a link, or an "off" answer shows nothing.
# The short code (16 hex digits, four groups) comes from the same digest as the desktop's code, so the two can be compared.
ssh_status_lines() {
  local f="$CARD/ssh-answer.txt" addr port fp day digest short a b c d n mo dd
  local re_ip='^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$' re_port='^[0-9]{1,5}$'
  local re_fp='^SHA256:[A-Za-z0-9+/]{43}$' re_day='^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  local -a L=() parts=()
  [ -f "$f" ] && [ ! -L "$f" ] || return 0
  [ -z "$(tail -c1 "$f" 2>/dev/null)" ] || return 0
  mapfile -t L < "$f" 2>/dev/null || return 0
  [ "${#L[@]}" = 6 ] || return 0
  [ "${L[0]}" = format=1 ] && [ "${L[1]}" = state=on ] || return 0
  [[ "${L[2]}" == address=* && "${L[3]}" == port=* && "${L[4]}" == fingerprint=* && "${L[5]}" == day=* ]] || return 0
  addr=${L[2]#address=}; port=${L[3]#port=}; fp=${L[4]#fingerprint=}; day=${L[5]#day=}
  [[ "$addr" =~ $re_ip && "$port" =~ $re_port && "$fp" =~ $re_fp && "$day" =~ $re_day ]] || return 0
  # Each number 0-255 with no leading zero, and a private range only: 10/8, 172.16/12, 192.168/16, 169.254/16.
  IFS=. read -r -a parts <<< "$addr"
  for n in "${parts[@]}"; do [ "$n" -le 255 ] 2>/dev/null && [[ "$n" != 0?* ]] || return 0; done
  a=${parts[0]}; b=${parts[1]}
  if [ "$a" = 10 ] || { [ "$a" = 172 ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ]; } || { [ "$a" = 192 ] && [ "$b" = 168 ]; } || { [ "$a" = 169 ] && [ "$b" = 254 ]; }; then :; else return 0; fi
  # A real calendar month and day (the year is only checked for its shape).
  mo=${day:5:2}; dd=${day:8:2}
  [ "$((10#$mo))" -ge 1 ] && [ "$((10#$mo))" -le 12 ] && [ "$((10#$dd))" -ge 1 ] && [ "$((10#$dd))" -le 31 ] || return 0
  digest=$(printf '%s=' "${fp#SHA256:}" | base64 -d 2>/dev/null | od -An -tx1 -N8 2>/dev/null | tr -d ' \n' | tr 'a-f' 'A-F') || return 0
  [ "${#digest}" = 16 ] || return 0
  short="${digest:0:4}-${digest:4:4}-${digest:8:4}-${digest:12:4}"
  printf '%s\n' "This computer may connect: on" "Address: $addr" "Code: $short" "As of: $day"
}

status_text() {
  local volume backgrounds screensaver recording last
  volume=$(setting_of volume "")
  backgrounds=$(setting_of backgrounds off)
  screensaver=$(setting_of screensaver 0)
  recording=$(setting_of recordGames 0)
  last=$(sed -n 's/.*"time": "\(.*\)".*/\1/p' "$CARD/helper.json" 2>/dev/null | head -n 1)
  printf '%s\n' "RK3326 Studio $APP_VERSION" "Installed parts: $(installed_version)" "$(help_line)" ""
  games_where_lines
  printf '%s\n' ""
  if [ -n "$volume" ]; then printf '%s\n' "Start-up volume: $volume"; else printf '%s\n' "Start-up volume: left alone"; fi
  case "$backgrounds" in
    every-start) printf '%s\n' "Backgrounds: change at every start" ;;
    every-day) printf '%s\n' "Backgrounds: change each day" ;;
    *) printf '%s\n' "Backgrounds: off" ;;
  esac
  if [ "$screensaver" = 1 ]; then printf '%s\n' "Screensaver: pictures"; else printf '%s\n' "Screensaver: normal"; fi
  if [ "$recording" = 1 ]; then printf '%s\n' "Recording games: on"; else printf '%s\n' "Recording games: off"; fi
  if [ -n "$last" ]; then printf '%s\n' "Last start: $last"; else printf '%s\n' "Last start: not yet"; fi
  ssh_status_lines
  printf '%s\n' "" "Change these in the desktop app."
}

# One line: which way is chosen, and where it came from. Words only; the change itself is in screen_status.
help_line() {
  case "$HELP_LEVEL" in
    auto) printf '%s\n' "How much it does: Do it for me" ;;
    technical) printf '%s\n' "How much it does: Let me decide" ;;
    *) printf '%s\n' "How much it does: not chosen yet" ;;
  esac
  if [ "$HELP_SOURCE" = computer ]; then printf '%s\n' "  (set on the computer)"
  elif [ -n "$HELP_LEVEL" ]; then printf '%s\n' "  (chosen on this handheld)"; fi
}

# Offers a change when the answer was made on this handheld. "Not now" changes nothing. An answer set on the computer
# is changed there: the computer's line is the one that is used, so it is not offered here.
status_change_help() {
  local choice
  [ "$HELP_SOURCE" = computer ] && return 0
  # The way already chosen is the likely entry: it is the saved answer, so it is a safe source.
  local now=""
  case "$HELP_LEVEL" in auto) now="Do it for me" ;; technical) now="Let me decide" ;; esac
  if [ -n "$now" ]; then
    choice=$(MENU_DEFAULT="$now" MENU_REASON="The way you chose is already selected here." ui_menu "Change how much it does? Nothing changes until you choose." "Do it for me" "Let me decide" "Not now") || return 0
  else
    choice=$(ui_menu "Change how much it does? Nothing changes until you choose." "Do it for me" "Let me decide" "Not now") || return 0
  fi
  case "$choice" in
    "Do it for me") save_help_answer auto && HELP_LEVEL=auto && HELP_SOURCE=handheld ;;
    "Let me decide") save_help_answer technical && HELP_LEVEL=technical && HELP_SOURCE=handheld ;;
    *) return 0 ;;
  esac
  ui_msg "Saved. It takes effect at the next start."
}

screen_status() {
  local f="$FS/dev/shm/rk3326-studio-screen.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  status_text > "$f"
  ui_textbox "Status" "$f"
  rm -f -- "$f"
  status_change_help
  return 0
}

screen_entry "Status" screen_status
