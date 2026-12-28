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

status_text() {
  local volume backgrounds screensaver recording last
  volume=$(setting_of volume "")
  backgrounds=$(setting_of backgrounds off)
  screensaver=$(setting_of screensaver 0)
  recording=$(setting_of recordGames 0)
  last=$(sed -n 's/.*"time": "\(.*\)".*/\1/p' "$CARD/helper.json" 2>/dev/null | head -n 1)
  printf '%s\n' "RK3326 Studio $APP_VERSION" "Installed parts: $(installed_version)" ""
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
