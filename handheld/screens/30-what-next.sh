# RK3326 Studio screen: What next?
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# One random suggestion from rk3326-studio/what-next.txt ("Title (Console)" per line). It only suggests; it never starts
# a game. The first line is the app's own marker: never shown, never picked. The file is text from the card, so it is
# cleaned, cut to length, and never run.

WHAT_NEXT_MARKER='[rk3326_studio] what next'

# One random line. Prints a sentence when the list is missing or empty.
random_suggestion() {
  if [ ! -f "$CARD/what-next.txt" ] || [ -L "$CARD/what-next.txt" ] ||
     [ "$(head -n 1 "$CARD/what-next.txt" | tr -d '\r')" != "$WHAT_NEXT_MARKER" ]; then
    printf '%s\n' "Open the desktop app once to make the suggestion list."
    return 0
  fi
  head -c 65536 "$CARD/what-next.txt" | tail -n +2 | awk -v seed="$RANDOM" '
    BEGIN { srand(seed) }
    {
      line = $0
      gsub(/[^[:print:]]/, "", line)
      if (length(line) > 0 && length(line) <= 120) L[++n] = line
    }
    END { if (n > 0) print L[int(rand() * n) + 1]; else print "No suggestions in the list yet." }'
}

screen_what_next() {
  local pick rc
  while true; do
    pick=$(random_suggestion)
    if have_dialog; then
      # OK is "Another one"; the extra button is Back. B or Escape also goes back. Another one needs a press each time.
      dialog --backtitle "$APP_NAME" --title "What next?" --ok-label "Another one" --extra-button --extra-label "Back" \
        --msgbox "$pick" "$UI_H" "$UI_W" <"$UI_IN" >"$UI_OUT" 2>&1
      rc=$?
      ui_check "$rc"
      [ "$rc" -eq 0 ] || return 0
    else
      printf '%s\n' "$pick"
      return 0
    fi
  done
}

screen_entry "What next?" screen_what_next
