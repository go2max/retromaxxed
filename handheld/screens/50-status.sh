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

status_text() {
  local volume backgrounds screensaver recording last
  volume=$(setting_of volume "")
  backgrounds=$(setting_of backgrounds off)
  screensaver=$(setting_of screensaver 0)
  recording=$(setting_of recordGames 0)
  last=$(sed -n 's/.*"time": "\(.*\)".*/\1/p' "$CARD/helper.json" 2>/dev/null | head -n 1)
  printf '%s\n' "RK3326 Studio $APP_VERSION" "Installed parts: $(installed_version)" ""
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
  printf '%s\n' "" "Change these in the desktop app."
}

screen_status() {
  local f="$FS/dev/shm/rk3326-studio-screen.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  status_text > "$f"
  ui_textbox "Status" "$f"
  rm -f -- "$f"
  return 0
}

screen_entry "Status" screen_status
