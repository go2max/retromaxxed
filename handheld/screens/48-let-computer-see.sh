# RetroMaxxed screen: Let the computer see this screen
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Lets the computer read this handheld's screen for 10 minutes (issue #358). Off unless the person starts it here, each
# time. The start writes SCREEN_ALLOW_FILE with an end time. Stop, leaving the screen, and a restart all take it back:
# the reader refuses after the end time, and without the file it refuses at once. Nothing is recorded or sent from here.
# Plain POSIX sh (dash and BusyBox safe): no arrays and no [[ ]].

screen_allow_clock() { date '+%H:%M' 2>/dev/null || printf 'the set time'; }

# Writes the end time: now plus 10 minutes, as seconds since 1970. Written to a temporary name first, then moved.
screen_allow_start() {
  local now until_t
  now=$(date +%s 2>/dev/null) || return 1
  case "$now" in ''|*[!0-9]*) return 1 ;; esac
  until_t=$((now + 600))
  mkdir -p "$FS/dev/shm" 2>/dev/null
  printf '{"until": %s}\n' "$until_t" > "$SCREEN_ALLOW_FILE.tmp" && mv -f -- "$SCREEN_ALLOW_FILE.tmp" "$SCREEN_ALLOW_FILE"
}

screen_allow_stop() { rm -f -- "$SCREEN_ALLOW_FILE" "$SCREEN_ALLOW_FILE.tmp" 2>/dev/null; }

screen_let_computer_see() {
  local choice
  ui_yesno "Let the computer see this screen for 10 minutes? It can then take pictures of it. Everything on the screen is visible to it, including typed text and Wi-Fi passwords. Nothing is recorded here. Stop, or a restart, takes it back." no || return 0
  if ! screen_allow_start; then
    screen_allow_stop
    ui_msg "The computer could not be allowed to see the screen. Nothing was changed."
    return 0
  fi
  while true; do
    choice=$(ui_menu "The computer can see this screen until $(screen_allow_clock) and no later. Stop takes it back now. B also stops it." "Stop") || break
    case "$choice" in Stop) break ;; esac
  done
  screen_allow_stop
  ui_msg "The computer can no longer see this screen."
  return 0
}

screen_entry "Let the computer see this screen" screen_let_computer_see
