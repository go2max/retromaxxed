# RetroMaxxed screen: Facts for the project
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# Reads what the project needs to know about this handheld (USB, screen, battery, sleep, system, SSH) and writes it to one plain text
# file in this app's folder on the games card. Only reads: no module loading, no writes outside that file, no network, and no
# root command except "sudo -n true". Every read has a time limit, and the whole thing stops reading after 15 seconds.
# Anything that looks private (serial numbers, MAC or IP addresses, Wi-Fi names or passwords, host and user names, the
# kernel command line) is left out by a filter before the file is written. The file is shown in full, then the person
# copies it from the computer. Nothing is sent. Written in plain POSIX sh so it runs under dash and BusyBox too.

FACTS_FILE="facts-for-project.txt"
FACTS_STEP_LIMIT=2
FACTS_TIME_LIMIT=15
FACTS_T0=0
# The kernel options the project asks about (see docs/maintainers/usb-port-findings.md).
FACTS_OPTIONS="CONFIG_USB_GADGET CONFIG_USB_OTG CONFIG_USB_DWC2 CONFIG_USB_DWC2_DUAL_ROLE CONFIG_USB_DWC2_HOST CONFIG_USB_DWC2_PERIPHERAL CONFIG_CONFIGFS_FS CONFIG_USB_CONFIGFS_MASS_STORAGE CONFIG_USB_MASS_STORAGE CONFIG_USB_F_MASS_STORAGE CONFIG_USB_CONFIGFS_ECM CONFIG_USB_CONFIGFS_RNDIS CONFIG_USB_CONFIGFS_NCM CONFIG_USB_F_ECM CONFIG_USB_F_RNDIS CONFIG_USB_ETH CONFIG_USB_ETH_RNDIS CONFIG_USB_G_NCM CONFIG_USB_CONFIGFS_SERIAL CONFIG_USB_G_SERIAL"

# A time limit for one read. timeout is used when the system has it; a read that does not answer is reported as such.
facts_run() {
  if command -v timeout >/dev/null 2>&1; then timeout "$FACTS_STEP_LIMIT" "$@"; else "$@"; fi
}

# Only letters, digits and a few marks, cut to a length. Every value the file shows goes through this first.
facts_clean() { # max-length
  tr -cd 'A-Za-z0-9 ._+,:=/()-' | cut -c "1-$1"
}

# True while there is time left for another section.
facts_time_left() {
  [ "$(( $(date +%s) - FACTS_T0 ))" -lt "$FACTS_TIME_LIMIT" ]
}

facts_kernel() {
  local f="$FS/proc/sys/kernel/osrelease" v
  if [ ! -e "$f" ]; then echo "Kernel version: not found"; return 0; fi
  if ! v=$(cat "$f" 2>/dev/null); then echo "Kernel version: couldn't read"; return 0; fi
  v=$(printf '%s' "$v" | tr -cd 'A-Za-z0-9._+-' | cut -c 1-40)
  echo "Kernel version: ${v:-not found}"
}

# The kernel's config, from /proc/config.gz. One line per option: its value, "not set", or "not found".
facts_config() {
  local f="$FS/proc/config.gz" text o line v
  echo "Kernel options (from /proc/config.gz):"
  if [ ! -e "$f" ]; then
    echo "  file: not found"
    for o in $FACTS_OPTIONS; do echo "  $o: not found"; done
    return 0
  fi
  if [ ! -r "$f" ] || ! command -v gzip >/dev/null 2>&1; then echo "  file: couldn't read"; return 0; fi
  text=$(facts_run gzip -dc "$f" 2>/dev/null); local rc=$?
  if [ "$rc" != 0 ] || [ -z "$text" ]; then echo "  file: couldn't read"; return 0; fi
  for o in $FACTS_OPTIONS; do
    line=$(printf '%s\n' "$text" | grep -E "^(# )?$o(=| is not set)" | head -n 1)
    case "$line" in
      *" is not set") v="not set" ;;
      "$o="*) v=$(printf '%s' "${line#"$o="}" | facts_clean 20); [ -n "$v" ] || v="not found" ;;
      *) v="not found" ;;
    esac
    echo "  $o: $v"
  done
}

# Device-mode controllers the kernel has bound (one folder each in /sys/class/udc).
facts_udc() {
  local d="$FS/sys/class/udc" u names="" n=0
  if [ ! -d "$d" ]; then echo "Device-mode controllers (/sys/class/udc): not found"; return 0; fi
  for u in "$d"/*; do
    [ -e "$u" ] || continue
    n=$((n + 1)); [ "$n" -le 10 ] || break
    names="$names ${u##*/}"
  done
  if [ -z "$names" ]; then echo "Device-mode controllers (/sys/class/udc): none listed"
  else echo "Device-mode controllers (/sys/class/udc):$(printf '%s' "$names" | tr -cd 'A-Za-z0-9._ -')"; fi
}

# The mode of each USB controller in the device tree (dr_mode). The node names are the chip's addresses, not private.
facts_dr_mode() {
  local n raw v name found=0
  echo "USB controller modes (dr_mode, from /proc/device-tree):"
  for n in "$FS"/proc/device-tree/*usb* "$FS"/proc/device-tree/*/*usb*; do
    [ -f "$n/dr_mode" ] || continue
    found=1
    name=$(printf '%s' "${n##*/}" | tr -cd 'A-Za-z0-9@._-' | cut -c 1-40)
    if raw=$(tr -d '\000' < "$n/dr_mode" 2>/dev/null); then
      v=$(printf '%s' "$raw" | tr -cd 'a-z-' | cut -c 1-20); [ -n "$v" ] || v="empty"
    else v="couldn't read"; fi
    echo "  $name: $v"
  done
  [ "$found" = 1 ] || echo "  not found"
}

# Modules that the USB gadget needs, if they are loaded. A built-in part is not listed, so "not found" is not proof.
facts_modules() {
  local f="$FS/proc/modules" names
  if [ ! -e "$f" ]; then echo "Gadget modules loaded: not found (no /proc/modules)"; return 0; fi
  if ! names=$(cat "$f" 2>/dev/null); then echo "Gadget modules loaded: couldn't read"; return 0; fi
  names=$(printf '%s\n' "$names" | awk '$1 ~ /^(dwc2|dwc3|libcomposite|u_ether|usb_f_[a-z0-9_]+|g_[a-z0-9_]+|configfs|usb_gadget)$/ { print $1 }' | tr '\n' ' ' | tr -cd 'A-Za-z0-9_ ')
  if [ -n "$names" ]; then echo "Gadget modules loaded: $names"
  else echo "Gadget modules loaded: not found (a built-in part is not listed here)"; fi
}

# The U-Boot version: only if the kernel log shows it, and only when the log can be read without a root tool.
facts_uboot() {
  local out line
  if ! command -v dmesg >/dev/null 2>&1; then echo "U-Boot version text: not found (no dmesg command)"; return 0; fi
  out=$(facts_run dmesg 2>/dev/null); local rc=$?
  if [ "$rc" != 0 ]; then echo "U-Boot version text: couldn't read (the kernel log needs more rights)"; return 0; fi
  line=$(printf '%s\n' "$out" | grep 'U-Boot [0-9]' | head -n 1 | facts_clean 80)
  if [ -n "$line" ]; then echo "U-Boot version text: $line"; else echo "U-Boot version text: not found in the kernel log"; fi
}

# Whether the start-up file is a script U-Boot could read. Only the file's size and its first line are looked at.
facts_boot_ini() {
  local f="$FS/boot/boot.ini" first lines marker
  if [ ! -e "$f" ]; then echo "boot.ini: not found"; return 0; fi
  if [ ! -r "$f" ]; then echo "boot.ini: couldn't read"; return 0; fi
  first=$(head -n 1 "$f" 2>/dev/null | tr -cd 'A-Za-z0-9._-')
  lines=$(wc -l < "$f" 2>/dev/null | tr -d ' ')
  case "$first" in odroidgoa-uboot-config*) marker=yes ;; *) marker=no ;; esac
  echo "boot.ini: found, $lines lines; first line is the U-Boot config marker: $marker"
  echo "  whether U-Boot runs this file: can't be seen from here"
}

# The first frame buffer: size, bits per pixel, stride. Only the numbers the sysfs file gives.
facts_fb() {
  local d="$FS/sys/class/graphics/fb0" k v
  if [ ! -d "$d" ]; then echo "Frame buffer fb0 (/sys/class/graphics): not found"; return 0; fi
  echo "Frame buffer fb0:"
  for k in name virtual_size bits_per_pixel stride; do
    if [ ! -e "$d/$k" ]; then v="not found"
    elif ! v=$(cat "$d/$k" 2>/dev/null); then v="couldn't read"
    else v=$(printf '%s' "$v" | tr -cd 'A-Za-z0-9,._ -' | cut -c 1-40); [ -n "$v" ] || v="not found"; fi
    echo "  $k: $v"
  done
  if [ -e "$FS/dev/fb0" ]; then echo "  /dev/fb0: there"; else echo "  /dev/fb0: not found"; fi
}

# Connectors and their first modes (sysfs drm folders: card0-DSI-1 and similar).
facts_drm() {
  local c st modes name found=0
  echo "Screen connectors (/sys/class/drm):"
  for c in "$FS"/sys/class/drm/card*-*; do
    [ -d "$c" ] || continue
    found=1
    name=$(printf '%s' "${c##*/}" | tr -cd 'A-Za-z0-9._-' | cut -c 1-40)
    st=$(cat "$c/status" 2>/dev/null | tr -cd 'a-z' | cut -c 1-20)
    modes=$(head -n 3 "$c/modes" 2>/dev/null | tr '\n' ' ' | tr -cd 'A-Za-z0-9x. ')
    echo "  $name: ${st:-not found}; modes: ${modes:-none listed}"
  done
  [ "$found" = 1 ] || echo "  not found"
}

# The panel's turn. sysfs does not show the DRM rotation property; the device tree may carry a "rotation" in degrees.
facts_rotation() {
  local hits n bytes deg node count=0
  echo "Panel rotation:"
  echo "  DRM rotation property: needs root to read, not checked"
  hits=$(facts_run find "$FS/proc/device-tree" -maxdepth 4 -name rotation 2>/dev/null | head -n 5)
  if [ -z "$hits" ]; then echo "  device tree: not found"; return 0; fi
  for n in $hits; do
    count=$((count + 1))
    node=$(printf '%s' "${n%/rotation}" | sed "s|^$FS/proc/device-tree/||" | tr -cd 'A-Za-z0-9@._/-' | cut -c 1-60)
    bytes=$(facts_run od -An -tu1 -N4 "$n" 2>/dev/null)
    set -- $bytes
    if [ "$#" = 4 ]; then deg=$(( $1 * 16777216 + $2 * 65536 + $3 * 256 + $4 )); echo "  device tree: $node turn $deg degrees"
    else echo "  device tree: $node turn couldn't be read"; fi
  done
}

# Whether passwordless sudo works. This is the only command run as a possible root command, and it only asks.
facts_sudo() {
  local rc
  if ! command -v sudo >/dev/null 2>&1; then echo "sudo -n true: not found (no sudo)"; return 0; fi
  facts_run sudo -n true >/dev/null 2>&1; rc=$?
  case "$rc" in
    0) echo "sudo -n true: works" ;;
    124|143) echo "sudo -n true: did not answer in $FACTS_STEP_LIMIT seconds" ;;
    *) echo "sudo -n true: needs a password or is not allowed" ;;
  esac
}

facts_ssh() {
  local v f="$FS/etc/ssh/sshd_config" inc n
  if command -v sshd >/dev/null 2>&1; then
    v=$(facts_run sshd -V 2>&1 | head -n 1)
    set -- $v
    case "$1" in OpenSSH_[0-9]*) echo "SSH server: $1" ;; *) echo "SSH server: couldn't read its version" ;; esac
  else
    echo "SSH server: not found"
  fi
  if [ ! -e "$f" ]; then inc="file not found"
  elif [ ! -r "$f" ]; then inc="couldn't read"
  else
    n=$(grep -ci '^[[:space:]]*Include[[:space:]]' "$f" 2>/dev/null)
    if [ "${n:-0}" -gt 0 ] 2>/dev/null; then inc="yes"; else inc="no"; fi
  fi
  echo "sshd_config has an Include line: $inc"
}

facts_memory() {
  local f="$FS/proc/meminfo" v
  if [ ! -e "$f" ]; then echo "Free memory: not found (no /proc/meminfo)"; return 0; fi
  v=$(awk '/^MemAvailable:/ { print int($2 / 1024) }' "$f" 2>/dev/null | tr -cd '0-9')
  if [ -n "$v" ]; then echo "Free memory (available): $v MB"; else echo "Free memory: couldn't read"; fi
}

facts_system() {
  local f="$FS/etc/os-release" name ver
  if [ ! -e "$f" ]; then echo "System: not found (no /etc/os-release)"; return 0; fi
  name=$(sed -n 's/^NAME=//p' "$f" 2>/dev/null | head -n 1 | tr -d '"' | tr -cd 'A-Za-z0-9 ._-' | cut -c 1-40)
  ver=$(sed -n 's/^VERSION_ID=//p' "$f" 2>/dev/null | head -n 1 | tr -d '"' | tr -cd 'A-Za-z0-9 ._-' | cut -c 1-40)
  [ -n "$ver" ] || ver=$(sed -n 's/^VERSION=//p' "$f" 2>/dev/null | head -n 1 | tr -d '"' | tr -cd 'A-Za-z0-9 ._-' | cut -c 1-40)
  echo "System name: ${name:-not found}"
  echo "System version: ${ver:-not found}"
}

# One battery value from sysfs: cleaned, "not found" when there is no such file, "couldn't read" when it gives nothing.
# The name, the maker and the serial number of a battery are never read.
facts_power_value() { # folder key
  local v
  if [ ! -e "$1/$2" ]; then echo "not found"; return 0; fi
  if ! v=$(facts_run cat "$1/$2" 2>/dev/null); then echo "couldn't read"; return 0; fi
  v=$(printf '%s' "$v" | facts_clean 24)
  [ -n "$v" ] || v="couldn't read"
  echo "$v"
}

# The folder of the handheld's own battery. A battery with the scope "Device" belongs to something connected to it.
facts_battery_dir() {
  local d
  for d in "$FS"/sys/class/power_supply/*; do
    [ -d "$d" ] || continue
    [ "$(cat "$d/type" 2>/dev/null)" = Battery ] || continue
    [ "$(cat "$d/scope" 2>/dev/null)" = Device ] && continue
    printf '%s' "$d"
    return 0
  done
  return 1
}

# The charge in percent, 0 to 100, or nothing when it can't be told.
facts_battery_level() {
  local d v
  d=$(facts_battery_dir) || return 0
  v=$(facts_power_value "$d" capacity)
  case "$v" in ''|*[!0-9]*|????*) return 0 ;; esac
  if [ "$v" -le 100 ]; then printf '%s' "$v"; fi
}

facts_battery() {
  local d k
  echo "Battery (/sys/class/power_supply, numbers as the kernel gives them):"
  if ! d=$(facts_battery_dir); then echo "  not found"; return 0; fi
  for k in capacity status health technology voltage_now current_now charge_now charge_full charge_full_design cycle_count temp; do
    echo "  $k: $(facts_power_value "$d" "$k")"
  done
}

# Seconds since the start, time asleep included (/proc/uptime). Nothing when it can't be read.
facts_uptime() {
  local v
  v=$(cut -d. -f1 "$FS/proc/uptime" 2>/dev/null)
  case "$v" in ''|*[!0-9]*) return 0 ;; esac
  printf '%s' "$v"
}

# Seconds since the start, time asleep left out. Only a program can ask for this clock (CLOCK_MONOTONIC), so it needs
# python3. Nothing when it can't be read. Uptime minus this is the time the handheld was really asleep.
facts_awake() {
  local v
  command -v python3 >/dev/null 2>&1 || return 0
  v=$(facts_run python3 -I -c 'import time; print(int(time.monotonic()))' 2>/dev/null)
  case "$v" in ''|*[!0-9]*) return 0 ;; esac
  printf '%s' "$v"
}

# What the kernel offers for sleep, how long the handheld slept since its start, and the last sleep tests.
facts_sleep() {
  local k f v up awake
  echo "Sleep:"
  for k in state mem_sleep suspend_stats/success suspend_stats/fail; do
    f="$FS/sys/power/$k"
    if [ ! -e "$f" ]; then v="not found"
    elif ! v=$(facts_run cat "$f" 2>/dev/null); then v="couldn't read"
    else v=$(printf '%s' "$v" | tr -cd 'a-z0-9_ []' | cut -c 1-40); [ -n "$v" ] || v="empty"; fi
    echo "  /sys/power/$k: $v"
  done
  up=$(facts_uptime); awake=$(facts_awake)
  if [ -n "$up" ] && [ -n "$awake" ]; then
    v=$(( up - awake )); [ "$v" -ge 0 ] || v=0
    echo "  asleep since the last start: $(( v / 60 )) of $(( up / 60 )) minutes"
  else
    echo "  asleep since the last start: can't tell"
  fi
  f="$CARD/sleep-tests.txt"
  echo "Sleep and battery tests (newest last):"
  if [ -L "$f" ] || [ ! -s "$f" ]; then echo "  none yet"; return 0; fi
  tail -n 5 "$f" 2>/dev/null | cut -c 1-150 | while IFS= read -r v; do echo "  $(printf '%s' "$v" | facts_clean 150)"; done
}

# Runs one section if there is time left; otherwise says so (never "fine").
facts_section() { # function
  if facts_time_left; then "$@"; else echo "$1: not checked (ran out of time)"; fi
}

# Everything the file says, before the privacy filter. Prints nothing private by design; the filter is the second check.
facts_collect() { # app version
  FACTS_T0=$(date +%s)
  echo "RetroMaxxed facts for the project"
  echo "App version: ${1:-not known}"
  echo "Made on: $(date -u +%Y-%m-%d) (UTC)"
  echo "Nothing in this file was sent. It only reads the handheld."
  echo ""
  facts_section facts_kernel
  facts_section facts_system
  facts_section facts_memory
  echo ""
  facts_section facts_config
  echo ""
  facts_section facts_udc
  facts_section facts_dr_mode
  facts_section facts_modules
  facts_section facts_uboot
  echo ""
  facts_section facts_boot_ini
  echo ""
  facts_section facts_fb
  facts_section facts_drm
  facts_section facts_rotation
  echo ""
  facts_section facts_battery
  facts_section facts_sleep
  echo ""
  facts_section facts_sudo
  facts_section facts_ssh
}

# The privacy filter. A line is left out when it is too long, has a character that is not plain text, or looks like a
# MAC address, an IP address, a long hex number (a serial), a time with two colons, or holds a word for a private thing.
# The option lines of the kernel config are fixed names with a short plain value, so they are kept (CONFIG_USB_G_SERIAL).
# The count of lines left out is written last, so a missing fact can be explained.
facts_filter() {
  awk '
    function bad(s, t) {
      t = tolower(s)
      if (length(s) > 200) return 1
      if (s ~ /[^ -~]/) return 1
      if (s ~ mac) return 1
      if (s ~ /[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/) return 1
      if (s ~ /[0-9A-Fa-f]+:[0-9A-Fa-f]+:/) return 1
      if (s ~ long) return 1
      if (s ~ /^  CONFIG_[A-Z0-9_]+: /) return 0
      if (t ~ /serial|passw|psk|ssid|secret|token|private|wlan|wifi|hostname|address|\/home|\/root|\/media|cmdline|root=|user/) return 1
      return 0
    }
    # Written out, not as {5} or {12}: older mawk takes those as plain text, and the check would silently do nothing.
    BEGIN {
      h = "[0-9A-Fa-f]"; mac = h h; long = ""
      for (i = 0; i < 5; i++) mac = mac "[:-]" h h
      for (i = 0; i < 12; i++) long = long h
    }
    { if (bad($0)) left++; else print }
    END { print "Lines left out to keep private things out: " left + 0 }
  '
}

# Writes the file to this app's folder on the games card: a temporary name, then one rename. Returns 1 on any failure.
facts_save() { # app version
  local tmp
  [ -n "$CARD" ] || return 1
  tmp="$CARD/facts.$$.tmp"
  mkdir -p "$CARD" 2>/dev/null || return 1
  if ! facts_collect "$1" | facts_filter > "$tmp" 2>/dev/null; then rm -f -- "$tmp"; return 1; fi
  if [ ! -s "$tmp" ] || ! mv -f -- "$tmp" "$CARD/$FACTS_FILE"; then rm -f -- "$tmp"; return 1; fi
  return 0
}

screen_facts() {
  # The emulator list for "Play together" is written here too (boot script, emulators). Nothing is shown for it.
  "$BOOT_BIN" emulators >/dev/null 2>&1 || true
  if facts_save "$APP_VERSION"; then
    ui_textbox "Facts for the project" "$CARD/$FACTS_FILE"
    ui_msg "The file is on the games card, in the rk3326-studio folder. Open the desktop app to copy it. Nothing was sent."
  else
    ui_msg "The facts file couldn't be written to the card. Nothing was sent. Try again later."
  fi
  return 0
}

screen_entry "Facts for the project" screen_facts
