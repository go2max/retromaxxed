# RK3326 Studio screen: Test this handheld
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Three pages, in order: buttons and sticks (live; Start goes on), full-screen colours (a press goes to the next one),
# and one short tone (A: heard, B: not heard, Start: play it again). The tone plays at the volume already set; this
# never raises it. Select and Start together ends the test at any time. It also ends by
# itself after 30 seconds with no press, so a broken button can't trap anyone. When it ends, one small result file is
# written in this app's folder. Nothing else on the card or the system is changed.
# Needs evtest and timeout. Without them, or without a button device, one sentence says so and nothing is changed.

TESTER_QUIET=3            # seconds without a press or a push before a stick that moves is "moves while untouched"
TESTER_RESULT="$CARD/handheld-test.txt"
# Where the frames go: the screen, or (tests only, when the test root is set) a file the tests can read.
TESTER_SCREEN="$UI_OUT"
TESTER_COLOUR_NAMES=(red green blue white black)
TESTER_COLOUR_CODES=(196 46 21 231 16)
TESTER_BUTTON_LABELS=(A B X Y L1 R1 L2 R2 L3 R3 Select Start Up Down Left Right)

# Stick axes. Left: ABS_X and ABS_Y. Right: ABS_RX and ABS_RY. The d-pad comes as hat axes.
declare -A T_DOWN=() T_SEEN=() DOWN_SINCE=() HOLD_FIRED=() OTHERS_SEEN=()
declare -A AX_MIN=() AX_MAX=() AX_VAL=() AX_SEEN=() AX_MOVED=() AX_ACTIVE_AT=() AX_DRIFT=()
OTHERS=(); LINEBUF=0
T_ON=0; EVPID=""; EVFD=""; END=""; PAGE=buttons; COL=0; SOUND=""
T_START=0; T_LAST_PRESS=0; LAST_FRAME=""; TESTER_ROWS=17; TESTER_COLS=45
TESTER_SHOWN=(); TESTER_REACHED_SOUND=0; TESTER_REACHED_COLOURS=0; TESTER_ANY_PRESS=0

# How long without a press ends the test. The test folder can set a shorter one (for tests only).
tester_idle_limit() {
  local n=30
  if [ -n "$FS" ] && [ -n "${RK3326_STUDIO_TEST_IDLE_SECONDS:-}" ]; then n=$RK3326_STUDIO_TEST_IDLE_SECONDS; fi
  case "$n" in ''|*[!0-9]*) n=30 ;; esac
  printf '%s' "$n"
}

# The button reader's device: the joystick that dArkOS names by path. Nothing else is guessed at.
tester_pad() {
  local p
  for p in "$FS"/dev/input/by-path/*-event-joystick; do
    if [ -e "$p" ]; then printf '%s' "$p"; return 0; fi
  done
  return 1
}

# The kernel's key name as our label. Aliases share a code (BTN_A is BTN_SOUTH in input-event-codes.h), so
# both names are here. A name we don't know comes back as "?NAME": it is shown as "Other button" and counts as a press.
tester_label_of() {
  case "$1" in
    BTN_SOUTH|BTN_A) echo A ;;  BTN_EAST|BTN_B) echo B ;;  BTN_NORTH|BTN_X) echo X ;;  BTN_WEST|BTN_Y) echo Y ;;
    BTN_TL) echo L1 ;;    BTN_TR) echo R1 ;;   BTN_TL2) echo L2 ;;    BTN_TR2) echo R2 ;;
    BTN_THUMBL) echo L3 ;; BTN_THUMBR) echo R3 ;; BTN_SELECT) echo Select ;; BTN_START) echo Start ;;
    BTN_DPAD_UP) echo Up ;; BTN_DPAD_DOWN) echo Down ;; BTN_DPAD_LEFT) echo Left ;; BTN_DPAD_RIGHT) echo Right ;;
    *) printf '?%s' "$1" ;;
  esac
}

# Sets a button down or up. A press (going down) is counted once, and may move the page on.
tester_set() { # label 1|0
  local label="$1" down="$2"
  if [ "$down" = 1 ]; then
    [ "${T_DOWN[$label]:-0}" = 1 ] && return 0
    T_DOWN[$label]=1
    DOWN_SINCE[$label]=${EPOCHREALTIME/./}
    HOLD_FIRED[$label]=0
    tester_press "$label"
  else
    T_DOWN[$label]=0
  fi
}

tester_press() { # label, when it goes down
  local label="$1"
  T_SEEN[$label]=1
  T_LAST_PRESS=$SECONDS
  TESTER_ANY_PRESS=1
  if [ "${T_DOWN[Select]:-0}" = 1 ] && [ "${T_DOWN[Start]:-0}" = 1 ]; then
    tester_action quit
    return 0
  fi
  case "$PAGE" in
    buttons) [ "$label" = Start ] && tester_action go ;;
    colours) tester_action go ;;
    sound)
      case "$label" in
        A) tester_action heard ;;
        B) tester_action notheard ;;
        Start) tester_action replay ;;
      esac ;;
  esac
}

# Where a stick is: -1, 0 or 1 on one axis, by how far it is from the middle of its range.
tester_axis_dir() { # abs
  local a="$1" mn="${AX_MIN[$1]:-}" mx="${AX_MAX[$1]:-}" v="${AX_VAL[$1]:-}" c h d
  if [ -z "$mn" ] || [ -z "$mx" ] || [ -z "$v" ]; then printf 'none'; return 0; fi
  c=$(( (mn + mx) / 2 )); h=$(( (mx - mn) / 2 )); [ "$h" -gt 0 ] || h=1
  d=$(( v - c ))
  if [ $(( 2 * d )) -gt "$h" ]; then printf '1'
  elif [ $(( 2 * d )) -lt $(( -h )) ]; then printf -- '-1'
  else printf '0'; fi
}

# In the middle zone (a quarter of the half-range either way) and so not pushed.
tester_axis_rest() { # abs
  local a="$1" mn="${AX_MIN[$1]:-}" mx="${AX_MAX[$1]:-}" v="${AX_VAL[$1]:-}" c h d
  c=$(( (mn + mx) / 2 )); h=$(( (mx - mn) / 2 )); [ "$h" -gt 0 ] || h=1
  d=$(( v - c )); [ "$d" -lt 0 ] && d=$(( -d ))
  [ $(( 4 * d )) -le "$h" ]
}

tester_stick_word() { # x-abs y-abs -> "centre", "up-left", "no range" or "not seen"
  local x="$1" y="$2" dx dy w=""
  if [ -z "${AX_SEEN[$x]:-}" ] && [ -z "${AX_SEEN[$y]:-}" ]; then printf 'not seen'; return 0; fi
  if [ -z "${AX_MIN[$x]:-}" ] || [ -z "${AX_MAX[$x]:-}" ] || [ -z "${AX_MIN[$y]:-}" ] || [ -z "${AX_MAX[$y]:-}" ]; then
    printf 'no range'; return 0
  fi
  dy=$(tester_axis_dir "$y"); dx=$(tester_axis_dir "$x")
  case "$dy" in -1) w=up ;; 1) w=down ;; esac
  case "$dx" in -1) w="${w:+$w-}left" ;; 1) w="${w:+$w-}right" ;; esac
  printf '%s' "${w:-centre}"
}

# Event lines from evtest. Some are key presses, some stick axes. Unknown lines are ignored.
tester_line() {
  local line="$1" re_key re_abs re_info re_range
  re_key='type [0-9]+ \(EV_KEY\), code [0-9]+ \(([A-Za-z0-9_]+)\), value (-?[0-9]+)'
  re_abs='type [0-9]+ \(EV_ABS\), code [0-9]+ \(([A-Za-z0-9_]+)\), value (-?[0-9]+)'
  re_info='^Event code [0-9]+ \(([A-Za-z0-9_]+)\)'
  re_range='^[[:space:]]*(Min|Max)[[:space:]]+(-?[0-9]+)'
  if [[ $line == Event:* ]]; then
    if [[ $line =~ $re_key ]]; then
      local label name; label=$(tester_label_of "${BASH_REMATCH[1]}")
      if [[ $label == '?'* ]]; then
        name=${label#?}
        label="Other:$name"
        [ -n "${OTHERS_SEEN[$name]:-}" ] || { OTHERS_SEEN[$name]=1; OTHERS+=("$name"); }
      fi
      [ -n "$label" ] || return 0
      case "${BASH_REMATCH[2]}" in
        1) tester_set "$label" 1 ;;
        0) tester_set "$label" 0 ;;
      esac
    elif [[ $line =~ $re_abs ]]; then
      tester_axis "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
    fi
  elif [[ $line =~ $re_info ]]; then
    TI_CUR="${BASH_REMATCH[1]}"
  elif [[ $line =~ $re_range ]]; then
    case "$TI_CUR" in
      ABS_*)
        if [ "${BASH_REMATCH[1]}" = Min ]; then AX_MIN[$TI_CUR]="${BASH_REMATCH[2]}"; else AX_MAX[$TI_CUR]="${BASH_REMATCH[2]}"; fi ;;
    esac
  fi
}
TI_CUR=""

tester_axis() { # ABS name, value
  local a="$1" v="$2" prev quiet_from
  case "$a" in
    ABS_HAT0X)
      tester_set Left 0; tester_set Right 0
      [ "$v" = -1 ] && tester_set Left 1
      [ "$v" = 1 ] && tester_set Right 1
      return 0 ;;
    ABS_HAT0Y)
      tester_set Up 0; tester_set Down 0
      [ "$v" = -1 ] && tester_set Up 1
      [ "$v" = 1 ] && tester_set Down 1
      return 0 ;;
    ABS_X|ABS_Y|ABS_RX|ABS_RY) ;;
    *) return 0 ;;
  esac
  prev="${AX_VAL[$a]:-}"
  AX_SEEN[$a]=1
  AX_VAL[$a]="$v"
  [ -n "${AX_MIN[$a]:-}" ] && [ -n "${AX_MAX[$a]:-}" ] || return 0
  if [ "$(tester_axis_dir "$a")" != 0 ]; then
    AX_MOVED[$a]=1; AX_ACTIVE_AT[$a]=$SECONDS
    return 0
  fi
  # Moved inside the middle zone: a drift only if nothing was pressed or pushed for a few seconds.
  if [ -n "$prev" ] && [ "$prev" != "$v" ] && tester_axis_rest "$a"; then
    quiet_from=$T_LAST_PRESS
    [ "${AX_ACTIVE_AT[$a]:-0}" -gt "$quiet_from" ] && quiet_from=${AX_ACTIVE_AT[$a]}
    if [ $(( SECONDS - quiet_from )) -ge "$TESTER_QUIET" ]; then AX_DRIFT[$a]=1; fi
  fi
}

# A page change, from a press or a key. go: next; heard, notheard, replay: the tone page; quit: end now.
tester_action() {
  case "$1" in
    go)
      case "$PAGE" in
        buttons) PAGE=colours; COL=0; TESTER_REACHED_COLOURS=1; TESTER_SHOWN+=("${TESTER_COLOUR_NAMES[0]}") ;;
        colours)
          if [ "$COL" -lt $(( ${#TESTER_COLOUR_NAMES[@]} - 1 )) ]; then
            COL=$((COL + 1)); TESTER_SHOWN+=("${TESTER_COLOUR_NAMES[$COL]}")
          else
            PAGE=sound; TESTER_REACHED_SOUND=1; tester_tone
          fi ;;
      esac ;;
    heard) [ "$PAGE" = sound ] && { SOUND=heard; END=finished; } ;;
    notheard) [ "$PAGE" = sound ] && { SOUND="not heard"; END=finished; } ;;
    replay) [ "$PAGE" = sound ] && tester_tone ;;
    hold) [ "$PAGE" != sound ] && tester_action go ;;
    quit) END=quit ;;
  esac
  T_LAST_PRESS=$SECONDS
}

# A button held for 2 seconds goes on: a way forward that needs no named button.
tester_hold_check() {
  local label now
  now=${EPOCHREALTIME/./}
  for label in "${!T_DOWN[@]}"; do
    if [ "${T_DOWN[$label]}" = 1 ] && [ "${HOLD_FIRED[$label]:-0}" = 0 ] && [ -n "${DOWN_SINCE[$label]:-}" ] \
       && [ $(( now - DOWN_SINCE[$label] )) -ge 2000000 ]; then
      HOLD_FIRED[$label]=1
      tester_action hold
    fi
  done
}

# Drops what evtest sent meanwhile (presses during the tone, or at start-up). Its header lines still count, for the
# axis ranges. Waits for the given quiet time, at most 300 lines. Buttons are then taken as up, so none stays stuck.
tester_drain() { # quiet seconds
  local line n=0 k
  while [ "$n" -lt 300 ] && read -r -t "$1" -u "$EVFD" line; do
    n=$((n + 1))
    [[ $line == Event:* ]] || tester_line "$line"
  done
  for k in "${!T_DOWN[@]}"; do T_DOWN[$k]=0; done
}

# Drops only what evtest had already sent when the tone ended: presses queued during the tone. Anything after that is
# read as normal, so an answer that comes after the tone is never lost. Nothing waits here.
tester_drain_queued() {
  local line n=0 k
  while [ "$n" -lt 300 ] && read -r -t 0.01 -u "$EVFD" line; do
    n=$((n + 1))
    [[ $line == Event:* ]] || tester_line "$line"
  done
  for k in "${!T_DOWN[@]}"; do T_DOWN[$k]=0; done
}

# One short tone, with the volume as it is. Nothing here changes the volume.
tester_tone() {
  if command -v speaker-test >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
    SOUND_TRIED=1
    timeout 2 speaker-test -t sine -f 440 -l 1 >/dev/null 2>&1
    tester_drain_queued
  else
    SOUND_TRIED=0
    SOUND="not played (speaker-test is missing)"
    END=finished
  fi
}
SOUND_TRIED=""

# ---- Drawing. One frame at a time, clipped to the screen size, redrawn only when it changes. ----

# Rows are added to FRAME directly: a command substitution would drop the line ends.
FRAME=""
tester_row() { # text: one line, cut to the screen width
  FRAME+=$(printf '\033[K%.*s' "$TESTER_COLS" "$1")$'\n'
}

tester_frame() {
  local i lb rb tick_l tick_r blank="" secs_left stick_l stick_r
  secs_left=$(( $(tester_idle_limit) - (SECONDS - T_LAST_PRESS) ))
  [ "$secs_left" -lt 0 ] && secs_left=0
  if [ "$PAGE" = colours ]; then
    FRAME=$(printf '\033[H\033[48;5;%sm\033[2J' "${TESTER_COLOUR_CODES[$COL]}")
    printf '%s' "$FRAME"
    return 0
  fi
  [ "$TESTER_ROWS" -ge 20 ] && blank=$'\n'
  FRAME=$(printf '\033[H\033[0m')
  if [ "$PAGE" = buttons ]; then
    tester_row "Test this handheld: buttons and sticks"
    tester_row "Press each button. A ticked one was pressed."
    FRAME+=$blank
    for (( i = 0; i < 9; i++ )); do
      lb="${TESTER_BUTTON_LABELS[$i]}"; rb="${TESTER_BUTTON_LABELS[$((i + 9))]:-}"
      tick_l=" "; tick_r=" "
      [ "${T_SEEN[$lb]:-0}" = 1 ] && tick_l=x
      [ -n "$rb" ] && [ "${T_SEEN[$rb]:-0}" = 1 ] && tick_r=x
      tester_row "$(printf '[%s] %-7s   [%s] %s' "$tick_l" "$lb" "$tick_r" "$rb")"
    done
    FRAME+=$blank
    stick_l=$(tester_stick_word ABS_X ABS_Y)
    stick_r=$(tester_stick_word ABS_RX ABS_RY)
    tester_row "Left stick:  $stick_l, moved: $(tester_yesno "${AX_MOVED[ABS_X]:-}${AX_MOVED[ABS_Y]:-}")"
    tester_row "Right stick: $stick_r, moved: $(tester_yesno "${AX_MOVED[ABS_RX]:-}${AX_MOVED[ABS_RY]:-}")"
    if [ "${#OTHERS[@]}" -gt 0 ]; then tester_row "Other button: ${OTHERS[*]}"; fi
    if [ -n "${AX_DRIFT[ABS_X]:-}${AX_DRIFT[ABS_Y]:-}" ]; then tester_row "Moves while untouched: left stick"; fi
    if [ -n "${AX_DRIFT[ABS_RX]:-}${AX_DRIFT[ABS_RY]:-}" ]; then tester_row "Moves while untouched: right stick"; fi
    FRAME+=$blank
    tester_row "Start goes on to the colours. Select and Start together quit."
  else
    tester_row "Test this handheld: sound"
    FRAME+=$blank
    if [ "$SOUND_TRIED" = 0 ]; then
      tester_row "There is no tone tool on this system, so this was skipped."
    else
      tester_row "Did you hear one short tone?"
      tester_row "A: yes, heard it.   B: no.   Start: play it again."
    fi
  fi
  FRAME+=$blank
  tester_row "Ends by itself after $(tester_idle_limit) s with no press (${secs_left} s left)."
  FRAME=${FRAME%$'\n'}
  printf '%s\033[J' "$FRAME"
}

tester_yesno() { # non-empty means yes
  if [ -n "$1" ]; then printf yes; else printf no; fi
}

tester_draw() {
  local frame
  frame=$(tester_frame)
  if [ "$frame" != "$LAST_FRAME" ]; then
    printf '%s' "$frame" >> "$TESTER_SCREEN" 2>/dev/null
    LAST_FRAME="$frame"
  fi
}

# ---- Start and stop. The reader is our own evtest, bounded by timeout; the console is put back on every way out. ----

tester_trap_on() {
  trap 'tester_abort 130' INT
  trap 'tester_abort 143' TERM
}

tester_abort() { # status
  tester_stop
  stop_ui
  exit "$1"
}

# gptokeyb keeps typing every press into the console while the test runs. Those keys are hidden during the test and
# thrown away after it; otherwise they would close the result and then press things in the menu.
TESTER_STTY=""
tester_keys_hide() {
  TESTER_STTY=$(stty -g < "$UI_IN" 2>/dev/null) || TESTER_STTY=""
  if [ -n "$TESTER_STTY" ]; then stty -echo -icanon min 1 time 0 < "$UI_IN" 2>/dev/null; fi
}
tester_keys_drop() {
  local junk n=0
  [ -n "$TESTER_STTY" ] || return 0
  # Stops at the first quiet moment; the limit is for a button that is stuck down.
  while [ "$n" -lt 2000 ] && IFS= read -r -s -t 0.15 -n 1 -d '' junk < "$UI_IN" 2>/dev/null; do n=$((n + 1)); done
  stty "$TESTER_STTY" < "$UI_IN" 2>/dev/null
  TESTER_STTY=""
}

tester_stop() {
  [ "$T_ON" = 1 ] || return 0
  T_ON=0
  tester_keys_drop
  if [ -n "$EVPID" ]; then
    kill "$EVPID" 2>/dev/null
    wait "$EVPID" 2>/dev/null
    EVPID=""
  fi
  if [ -n "$EVFD" ]; then exec {EVFD}<&- 2>/dev/null; EVFD=""; fi
  printf '\033c\033[?25h' >> "$TESTER_SCREEN" 2>/dev/null
}

tester_begin() { # device
  local dev="$1" reader="evtest"
  if command -v stdbuf >/dev/null 2>&1; then reader="stdbuf -oL evtest"; LINEBUF=1; else LINEBUF=0; fi
  # shellcheck disable=SC2086
  exec {EVFD}< <(exec timeout 1800 $reader "$dev" 2>/dev/null)
  EVPID=$!
  T_ON=1
  tester_keys_hide
  if [ -n "$FS" ] && [ -n "${RK3326_STUDIO_TEST_SCREEN:-}" ]; then TESTER_SCREEN=$RK3326_STUDIO_TEST_SCREEN; fi
  tester_trap_on
  local rows cols
  read -r rows cols < <(stty size < "$TTY1" 2>/dev/null)
  case "$rows" in ''|*[!0-9]*) rows=17 ;; esac
  case "$cols" in ''|*[!0-9]*) cols=45 ;; esac
  TESTER_ROWS=$rows; TESTER_COLS=$cols
  T_START=$SECONDS; T_LAST_PRESS=$SECONDS
  printf '\033[?25l' >> "$TESTER_SCREEN" 2>/dev/null
  tester_drain 0.3
  T_LAST_PRESS=$SECONDS
}

tester_run() {
  local line rc limit
  limit=$(tester_idle_limit)
  while [ -z "$END" ]; do
    tester_draw
    if read -r -t 0.25 -u "$EVFD" line; then
      tester_line "$line"
    else
      rc=$?
      if [ "$rc" -le 128 ]; then END=reader-stopped; break; fi
    fi
    tester_hold_check
    if [ $(( SECONDS - T_LAST_PRESS )) -ge "$limit" ]; then END=idle; fi
  done
  tester_draw
}

# ---- The result file. Written beside the app's other files, to a temporary name first, then renamed. ----

tester_summary_lines() {
  local pressed="" missing="" lb ended skipped="" d
  for lb in "${TESTER_BUTTON_LABELS[@]}"; do
    if [ "${T_SEEN[$lb]:-0}" = 1 ]; then pressed+="${pressed:+, }$lb"; else missing+="${missing:+, }$lb"; fi
  done
  case "$END" in
    quit) ended="Select and Start together" ;;
    idle) ended="no press for $(tester_idle_limit) seconds" ;;
    reader-stopped) ended="the button reader stopped" ;;
    finished) ended="finished" ;;
    *) ended="not finished" ;;
  esac
  [ "$TESTER_REACHED_COLOURS" = 1 ] || skipped+="${skipped:+, }colours"
  [ "$TESTER_REACHED_SOUND" = 1 ] || skipped+="${skipped:+, }sound"
  d=$(date '+%Y-%m-%d %H:%M' 2>/dev/null)
  printf '%s\n' "RK3326 Studio: test this handheld" "Date: ${d:-not known}" "Ended: $ended"
  printf '%s\n' "Buttons pressed: ${pressed:-none}" "Buttons not pressed in this test: ${missing:-none}"
  printf '%s\n' "Other buttons pressed: ${OTHERS[*]:-none}"
  if [ "$LINEBUF" = 1 ]; then printf '%s\n' "Button reader: evtest in line mode (stdbuf)"
  else printf '%s\n' "Button reader: stdbuf missing, so evtest was not set to line mode; presses may show late"; fi
  printf '%s\n' "Left stick: $(tester_stick_summary ABS_X ABS_Y)" "Right stick: $(tester_stick_summary ABS_RX ABS_RY)"
  printf '%s\n' "Colours shown: ${TESTER_SHOWN[*]:-none}"
  if [ "$TESTER_REACHED_SOUND" = 1 ]; then printf '%s\n' "Sound: ${SOUND:-no answer}"; else printf '%s\n' "Sound: not reached"; fi
  printf '%s\n' "Skipped: ${skipped:-nothing}"
}

tester_stick_summary() { # x-abs y-abs
  local word moved untouched=no
  word=$(tester_stick_word "$1" "$2")
  if [ -n "${AX_MOVED[$1]:-}${AX_MOVED[$2]:-}" ]; then moved=yes; else moved=no; fi
  if [ -n "${AX_DRIFT[$1]:-}${AX_DRIFT[$2]:-}" ]; then untouched=yes; fi
  if [ "$word" = 'not seen' ] || [ "$word" = 'no range' ]; then
    printf 'not checked (%s); moved: no; moves while untouched: not checked' "$word"
  else
    printf 'last position %s; moved: %s; moves while untouched: %s' "$word" "$moved" "$untouched"
  fi
}

tester_save() {
  [ -n "$CARD" ] || return 1
  local tmp="$CARD/handheld-test.$$.tmp"
  mkdir -p "$CARD" 2>/dev/null || return 1
  if ! tester_summary_lines > "$tmp" 2>/dev/null; then rm -f -- "$tmp"; return 1; fi
  if ! mv -f -- "$tmp" "$TESTER_RESULT"; then rm -f -- "$tmp"; return 1; fi
  return 0
}

tester_finish() {
  tester_stop
  if [ "$UI_STARTED" = 1 ]; then
    trap 'stop_ui' EXIT
    trap 'stop_ui; exit 130' INT
    trap 'stop_ui; exit 143' TERM
  else
    trap - INT TERM
  fi
  if tester_save; then
    ui_msg "The test is finished. The result was saved to RK3326 Studio's folder, as handheld-test.txt."
  else
    ui_msg "The test is finished, but the result could not be saved. Nothing else was changed."
  fi
}

screen_tester() {
  local dev
  if ! command -v evtest >/dev/null 2>&1 || ! command -v timeout >/dev/null 2>&1; then
    ui_msg "This test needs evtest, which this system does not have. Nothing was changed."
    return 0
  fi
  dev=$(tester_pad) || dev=""
  if [ -z "$dev" ]; then
    ui_msg "No button device was found on this system, so this test can't run here. Nothing was changed."
    return 0
  fi
  if [ ! -r "$dev" ]; then
    ui_msg "The button device can't be read with the permission this app has, so this test can't run here. Nothing was changed."
    return 0
  fi
  TI_CUR=""
  tester_begin "$dev"
  tester_run
  tester_finish
  return 0
}

screen_entry "Test this handheld" screen_tester
