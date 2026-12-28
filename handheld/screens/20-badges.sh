# RK3326 Studio screen: Badges
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# The badges the desktop app wrote to rk3326-studio/badges.txt. The first line is the app's own marker: never shown.

BADGES_MARKER='[rk3326_studio] badges'

badges_text() {
  if [ -f "$CARD/badges.txt" ] && [ ! -L "$CARD/badges.txt" ] &&
     [ "$(head -n 1 "$CARD/badges.txt" | tr -d '\r')" = "$BADGES_MARKER" ]; then
    head -c 8192 "$CARD/badges.txt" | tail -n +2 | tr -d '\000-\010\013-\037\177' | cut -c1-56 | head -n 40
  else
    printf '%s\n' "No badges yet." "Badges appear as games are played."
  fi
}

screen_badges() {
  local f="$FS/dev/shm/rk3326-studio-screen.$$"
  mkdir -p "$FS/dev/shm" 2>/dev/null
  badges_text > "$f"
  ui_textbox "Badges" "$f"
  rm -f -- "$f"
  return 0
}

screen_entry "Badges" screen_badges
