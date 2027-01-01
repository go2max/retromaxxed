# RetroMaxxed screen: Sleep and battery test
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Two visits. The first writes down the charge and two clocks. Then the person starts a game, saves, and lets the handheld
# sleep. The second visit works out how long it really slept and what the battery lost, asks about the game and its save,
# and adds one line to sleep-tests.txt on the card (the newest 20 are kept). Nothing runs in between, so the test itself
# uses no battery. It never puts the handheld to sleep and changes no setting. The readings come from 55-facts.sh.

SLEEP_START="$STATE/sleep-test.txt"
SLEEP_RESULTS="$CARD/sleep-tests.txt"
SLEEP_KEEP=20
# A percent per hour is only worked out after this many minutes: the battery is read in whole percents.
SLEEP_RATE_MINUTES=60

# One value of the first visit: letters, digits and "-" only, or nothing.
sleep_start_value() { # key
  sed -n "s/^$1=\([A-Za-z0-9-]*\)$/\1/p" "$SLEEP_START" 2>/dev/null | head -n 1
}

sleep_start_number() { # key
  local v
  v=$(sleep_start_value "$1")
  case "$v" in ''|*[!0-9]*|??????????*) return 0 ;; esac
  printf '%s' "$((10#$v))"
}

# A random id the kernel makes at each start. It stays in the state folder and is never in the results or the facts.
sleep_boot_id() { tr -cd 'a-f0-9-' < "$FS/proc/sys/kernel/random/boot_id" 2>/dev/null | cut -c 1-40; }

sleep_suspends() { { tr -cd '0-9' < "$FS/sys/power/suspend_stats/success"; } 2>/dev/null | head -c 9; }

sleep_plugged() {
  local d
  d=$(facts_battery_dir) || return 0
  case "$(facts_power_value "$d" status)" in Charging|Full|"Not charging") printf 'yes' ;; Discharging) printf 'no' ;; esac
}

# Writes one file on the card: a temporary name, then one rename. Text comes from stdin.
sleep_write() { # file
  [ -L "$1" ] && return 1
  mkdir -p "${1%/*}" 2>/dev/null || return 1
  if cat > "$1.tmp" 2>/dev/null && [ -s "$1.tmp" ] && mv -f -- "$1.tmp" "$1"; then sync -- "$1" 2>/dev/null; return 0; fi
  rm -f -- "$1.tmp"
  return 1
}

sleep_begin() {
  local level up
  up=$(facts_uptime)
  if [ -z "$up" ]; then ui_msg "This handheld's clock can't be read, so the test can't be done here. Nothing was changed."; return 0; fi
  level=$(facts_battery_level)
  if ! printf '%s\n' "format=1" "boot=$(sleep_boot_id)" "up=$up" "awake=$(facts_awake)" "suspends=$(sleep_suspends)" \
    "level=$level" "plugged=$(sleep_plugged)" | sleep_write "$SLEEP_START"; then
    ui_msg "The card couldn't be written to, so the test was not started."
    return 0
  fi
  ui_msg "Started. Battery: ${level:-not known}${level:+ percent}.

1. Unplug the charger.
2. Leave this app, start a game and save.
3. Press the power button once to sleep.
4. Leave it, best overnight. Wake it and look at the game.
5. Open this test again."
}

# What the numbers say. Sets SLEEP_LINE (for the file) and SLEEP_WORDS (for the screen).
sleep_measure() {
  local up up0 awake awake0 level level0 susp susp0 total asleep minutes drop rate slept battery
  level=$(facts_battery_level); level0=$(sleep_start_number level)
  battery="battery ${level0:-not known} to ${level:-not known} percent"
  up=$(facts_uptime); up0=$(sleep_start_number up)
  SLEEP_RESTARTED=0
  if [ -z "$up" ] || [ -z "$up0" ] || [ "$up" -lt "$up0" ] || [ "$(sleep_boot_id)" != "$(sleep_start_value boot)" ]; then
    SLEEP_RESTARTED=1
    SLEEP_LINE="restarted or switched off during the test, $battery"
    SLEEP_WORDS="The handheld was switched off or restarted since the test began, so the time can't be measured. B${battery#b}."
    return 0
  fi
  total=$(( up - up0 )); minutes=$(( total / 60 ))
  awake=$(facts_awake); awake0=$(sleep_start_number awake)
  susp=$(sleep_suspends); susp0=$(sleep_start_number suspends)
  if [ -n "$awake" ] && [ -n "$awake0" ] && [ "$awake" -ge "$awake0" ]; then
    asleep=$(( total - (awake - awake0) )); [ "$asleep" -ge 0 ] || asleep=0
    slept="asleep $(( asleep / 60 )) min"
  elif [ -n "$susp" ] && [ -n "$susp0" ]; then
    if [ "$((10#$susp))" -gt "$susp0" ]; then slept="slept for an unknown time"; else slept="did not sleep"; fi
  else
    slept="time asleep not known"
  fi
  SLEEP_LINE="$minutes min, $slept, $battery"
  SLEEP_WORDS="Time: $minutes min, $slept. B${battery#b}."
  if [ "$(sleep_start_value plugged)" = yes ] || [ "$(sleep_plugged)" = yes ]; then
    SLEEP_LINE="$SLEEP_LINE, charger was in"
    SLEEP_WORDS="$SLEEP_WORDS The charger was in, so the battery numbers don't count."
  elif [ -n "$level" ] && [ -n "$level0" ] && [ "$level" -le "$level0" ] && [ "$minutes" -ge "$SLEEP_RATE_MINUTES" ]; then
    drop=$(( level0 - level ))
    rate=$(( (drop * 36000 + total / 2) / total ))
    SLEEP_LINE="$SLEEP_LINE, about $(( rate / 10 )).$(( rate % 10 )) percent an hour"
    SLEEP_WORDS="$SLEEP_WORDS About $(( rate / 10 )).$(( rate % 10 )) percent an hour."
  elif [ "$minutes" -lt "$SLEEP_RATE_MINUTES" ]; then
    SLEEP_WORDS="$SLEEP_WORDS Too short to say how fast the battery empties: leave it for an hour or more."
  fi
}

sleep_finish() {
  local game save="" choice when
  sleep_measure
  choice=$(ui_menu "Was your game still there when it woke up?" "Yes, it went on" "No, it was gone" "I had no game open") || return 0
  case "$choice" in
    "Yes, it went on") game="game went on" ;;
    "No, it was gone") game="game was gone" ;;
    "I had no game open") game="no game open" ;;
    *) return 0 ;;
  esac
  if [ "$game" != "no game open" ]; then
    choice=$(ui_menu "Does the save you made still load?" "I haven't checked" "Yes, it loads" "No, it doesn't") || return 0
    case "$choice" in
      "Yes, it loads") save=", save loads" ;;
      "No, it doesn't") save=", save does not load" ;;
      *) save=", save not checked" ;;
    esac
  fi
  when=$(date +%Y-%m-%d)
  if ! { [ -f "$SLEEP_RESULTS" ] && [ ! -L "$SLEEP_RESULTS" ] && tail -n "$((SLEEP_KEEP - 1))" "$SLEEP_RESULTS"
         printf '%s\n' "$when: $SLEEP_LINE, $game$save"; } | sleep_write "$SLEEP_RESULTS"; then
    ui_msg "$SLEEP_WORDS

The result couldn't be written to the card. The test is still open: try again later."
    return 0
  fi
  rm -f -- "$SLEEP_START"
  ui_msg "$SLEEP_WORDS

Saved on the card. Choose Facts for the project to add it to the text for the project."
}

screen_sleep_test() {
  local choice
  if [ -f "$SLEEP_START" ] && [ ! -L "$SLEEP_START" ] && [ "$(sleep_start_value format)" = 1 ]; then
    choice=$(ui_menu "A test is running. B goes back and leaves it running." "See the result" "Start again") || return 0
    case "$choice" in
      "See the result") sleep_finish ;;
      "Start again") sleep_begin ;;
    esac
    return 0
  fi
  if ui_yesno "This measures what the battery loses while the handheld sleeps, and whether your game is still there. It writes down the charge now, and again when you come back. It changes no setting. Start?"; then
    sleep_begin
  fi
  return 0
}

screen_entry "Sleep and battery test" screen_sleep_test
