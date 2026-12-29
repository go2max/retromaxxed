# RK3326 Studio screen: Bring back a save
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# The save copies the app keeps on the card (boot.sh: save_list and restore_copy). Pick the game, then the copy, then
# press once. The save that is there now is kept as a copy as well, so the bring-back can be undone the same way.

# The file name of a save from its hex (boot.sh writes names as hex). Control characters are shown as "?".
copy_name() { # keyhex
  local h="$1" out="" i c
  case "$h" in ''|*[!0-9a-f]*) printf '(unreadable name)'; return 0 ;; esac
  for (( i = 0; i + 1 < ${#h}; i += 2 )); do
    printf -v c "\\x${h:i:2}"
    out+=$c
  done
  printf '%s' "$out" | tr '\000-\037\177' '?'
}

# "about 3 Jan 2027" from a time in seconds. The handheld's clock may be wrong, so the date is only ever "about".
copy_when() { # seconds
  local d=""
  case "$1" in ''|*[!0-9]*) printf 'date not known'; return 0 ;; esac
  d=$(date -d "@$1" '+%-d %b %Y' 2>/dev/null) || d=""
  if [ -n "$d" ]; then printf 'about %s' "$d"; else printf 'date not known'; fi
}

screen_save_copies() {
  local f="$FS/dev/shm/rk3326-studio-copies.$$" store root key id ctr bytes when name game s r k label
  local -a names=() rows=() labels=()
  local -A game_of=() copy_of=()
  mkdir -p "$FS/dev/shm" 2>/dev/null
  if ! installed; then
    ui_msg "Install RK3326 Studio first. Then saves can be brought back from here."
    return 0
  fi
  "$BOOT_BIN" save-list > "$f" 2>/dev/null
  if [ ! -s "$f" ]; then
    rm -f -- "$f"
    ui_msg "No save copies yet. They are made when a game ends, and at each start, once Save copies is on in the desktop app."
    return 0
  fi
  while IFS=$'\t' read -r store root key id ctr bytes when; do
    case "$ctr$bytes$when" in *[!0-9]*|'') continue ;; esac
    name=$(copy_name "$key")
    [ "$root" = roms2 ] && name="$name (card 2)"
    game_of["$name"]="$root $key"
    rows+=("$name"$'\t'"$ctr"$'\t'"$store"$'\t'"$id"$'\t'"$bytes"$'\t'"$when")
  done < "$f"
  rm -f -- "$f"
  [ "${#rows[@]}" -gt 0 ] || { ui_msg "No save copies yet."; return 0; }
  mapfile -t names < <(printf '%s\n' "${!game_of[@]}" | LC_ALL=C sort)
  while true; do
    game=$(ui_menu "Choose a game. B goes back." "${names[@]}") || return 0
    [ -n "$game" ] || return 0
    read -r r k <<< "${game_of[$game]}"
    labels=()
    copy_of=()
    # Newest first, by counter (never by date). The label has the counter, the size and the time, as "about".
    while IFS=$'\t' read -r name ctr store id bytes when; do
      [ "$name" = "$game" ] || continue
      label="copy $ctr: $bytes bytes, $(copy_when "$when")"
      labels+=("$label")
      copy_of["$label"]="$store $id $ctr"
    done < <(printf '%s\n' "${rows[@]}" | LC_ALL=C sort -t $'\t' -k2,2nr)
    pick=$(ui_menu "Choose a copy. B goes back." "${labels[@]}") || continue
    [ -n "$pick" ] || continue
    read -r store id ctr <<< "${copy_of[$pick]}"
    # Replacing a save is always asked: No is marked first in both ways. The save there now is kept as a copy first.
    if ! ui_yesno "Bring back this copy of $game? The save there now is kept as a copy first." no; then continue; fi
    if [ "$("$BOOT_BIN" save-restore "$store" "$id" "$ctr" 2>/dev/null | tail -n 1)" = restored ]; then
      ui_msg "The save is back as it was in that copy. The save that was there is kept as a copy."
    else
      ui_msg "The save was not brought back. Nothing was changed."
    fi
    return 0
  done
}

screen_entry "Bring back a save" screen_save_copies
