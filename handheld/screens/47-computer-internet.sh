# RK3326 Studio screen: Use the computer's internet
# Licence: GPL-3.0-only
# Version: @@HELPER_VERSION@@
#
# A handheld with no Wi-Fi uses the computer's internet over the USB cable (issue #334). Off by default, and for this
# start only: nothing is saved, and a restart leaves nothing. The steps, in order: check (read only), load the two kernel
# modules, make a USB network device through configfs with fixed made-up MAC addresses, bring it up, ask the computer for
# an address by DHCP (udhcpc or dhclient), add the address and, only when there is no default route, a default route.
# "Connected" is shown only when an address on the internet answered a ping through the cable. Wi-Fi's route is never
# touched. Every failure, Stop, and leaving the screen take everything back in the reverse order.
# Kernel side: ECM for a Mac or Linux computer, RNDIS for Windows. Not tried on a real handheld yet.
# Plain POSIX sh (dash and BusyBox safe): no arrays and no [[ ]].

USB_NET_RUN="$FS/run/rk3326-studio-usb-net"
USB_NET_STATE="$USB_NET_RUN/state"
USB_NET_LEASE="$USB_NET_RUN/lease"
USB_NET_SCRIPT="$USB_NET_RUN/lease.sh"
USB_NET_PIDFILE="$USB_NET_RUN/dhcp.pid"
USB_NET_LEASES="$USB_NET_RUN/dhcp.leases"
USB_NET_CFG="$FS/sys/kernel/config/usb_gadget"
USB_NET_NAME="rk3326studio"
USB_NET_G="$USB_NET_CFG/$USB_NET_NAME"
USB_NET_IF="usb0"
USB_NET_NETDIR="$FS/sys/class/net"
USB_NET_UDCDIR="$FS/sys/class/udc"
# Made-up addresses, locally administered (the second digit is 2, 6, a or e). Not taken from the handheld.
USB_NET_DEV_MAC="02:4b:33:00:00:01"
USB_NET_HOST_MAC="02:4b:33:00:00:02"
USB_NET_TESTS="1.1.1.1 8.8.8.8"
USB_NET_NMCON="rk3326-studio-usb"
USB_NET_WAIT=20
if [ -n "$FS" ]; then USB_NET_WAIT="${RK3326_STUDIO_TEST_USB_WAIT:-20}"; fi
USB_NET_NM=0
USB_NET_GW=""
USB_NET_WHY=""
USB_NET_MISSING=""
USB_NET_UDC=""
USB_NET_CLIENT=""

# ---- Small helpers. Everything that changes the system goes through as_root (sudo -n on the handheld). ----

# Adds one line to the list of what was changed. Written BEFORE each change, so a failure half-way is still undone.
uin_put_line() { as_root sh -c 'printf "%s\n" "$1" >> "$2"' sh "$1" "$USB_NET_STATE"; }

# Runs a command as root. On failure, stops with the message and takes back what was started.
uin_try() { # message command...
  local msg="$1"
  shift
  if as_root "$@" >/dev/null 2>&1; then return 0; fi
  uin_fail "$msg"
  return 1
}

# Stops the start with a plain reason and takes back everything started so far.
uin_fail() { # message
  local tail=""
  USB_NET_WHY="$1"
  if uin_stop; then tail=" Everything started so far was taken back."; else tail=" Some parts could not be taken back. They go at the next start or restart."; fi
  USB_NET_WHY="$USB_NET_WHY$tail"
  return 1
}

# The first name in a folder (a device, a controller). Prints nothing when the folder is empty or missing.
uin_first_name() {
  local e
  for e in "$1"/*; do
    [ -e "$e" ] || continue
    printf '%s' "${e##*/}"
    return 0
  done
  return 1
}

uin_miss() { USB_NET_MISSING="${USB_NET_MISSING:+$USB_NET_MISSING
}$1"; }

uin_loaded() { [ -d "$FS/sys/module/$1" ]; }

# Loaded, built in, or present as a module file the kernel can load.
uin_has_module() {
  uin_loaded "$1" && return 0
  command -v modinfo >/dev/null 2>&1 && modinfo -n "$1" >/dev/null 2>&1
}

# The DHCP program this system has. udhcpc first, then dhclient. Nothing else is supported yet.
uin_client() {
  if command -v udhcpc >/dev/null 2>&1; then printf udhcpc; return 0; fi
  if command -v dhclient >/dev/null 2>&1; then printf dhclient; return 0; fi
  return 1
}

# Prints the prefix length for a dotted mask such as 255.255.255.0 (24). Fails for anything that is not a mask.
uin_prefix() {
  local o bits n=0 partial=0 IFS=.
  case "$1" in ''|*[!0-9.]*) return 1 ;; esac
  set -- $1
  [ "$#" -eq 4 ] || return 1
  for o do
    case "$o" in
      255) bits=8 ;; 254) bits=7 ;; 252) bits=6 ;; 248) bits=5 ;; 240) bits=4 ;; 224) bits=3 ;; 192) bits=2 ;; 128) bits=1 ;; 0) bits=0 ;;
      *) return 1 ;;
    esac
    if [ "$partial" = 1 ] && [ "$bits" -ne 0 ]; then return 1; fi
    if [ "$bits" -lt 8 ]; then partial=1; fi
    n=$((n + bits))
  done
  [ "$n" -gt 0 ] || return 1
  printf '%s' "$n"
}

# True for a dotted IPv4 address that a computer or a route can use: four numbers from 0 to 255, first one not 0.
uin_ipv4() {
  local x IFS=.
  case "$1" in ''|*[!0-9.]*|.*|*.|*..*) return 1 ;; esac
  set -- $1
  [ "$#" -eq 4 ] || return 1
  for x do
    case "$x" in ''|*[!0-9]*) return 1 ;; esac
    [ "${#x}" -le 3 ] || return 1
    [ "$x" -le 255 ] || return 1
  done
  [ "$1" -ne 0 ]
}

# One value from the lease file the lease script wrote (root's file, read as root).
uin_lease_value() { as_root sed -n "s/^$1=//p" "$USB_NET_LEASE" 2>/dev/null | head -n 1; }

uin_carrier() {
  local v
  v=$(cat "$USB_NET_NETDIR/$USB_NET_IF/carrier" 2>/dev/null) || return 1
  [ "$v" = 1 ]
}

# ---- Check: reads only. Sets USB_NET_UDC, USB_NET_CLIENT and USB_NET_MISSING (every missing part, not the first). ----

uin_check() { # ecm|rndis
  local fn="$1"
  USB_NET_MISSING=""
  USB_NET_UDC=$(uin_first_name "$USB_NET_UDCDIR") || USB_NET_UDC=""
  USB_NET_CLIENT=$(uin_client) || USB_NET_CLIENT=""
  [ -n "$USB_NET_UDC" ] || uin_miss "The USB port is not in device mode. The system shows no USB device controller. This app does not change the port."
  [ -d "$USB_NET_CFG" ] || uin_miss "The system's USB gadget settings (configfs) are not there."
  uin_has_module libcomposite || uin_miss "The kernel module libcomposite is not there."
  uin_has_module "usb_f_$fn" || uin_miss "The kernel module usb_f_$fn is not there."
  as_root true >/dev/null 2>&1 || uin_miss "Root access without a password (sudo -n) is not there."
  uin_nm_on || [ -n "$USB_NET_CLIENT" ] || uin_miss "No DHCP program is installed (udhcpc or dhclient), and NetworkManager is not running."
  command -v ip >/dev/null 2>&1 || uin_miss "The ip command is not installed."
  command -v ping >/dev/null 2>&1 || uin_miss "The ping command is not installed."
  [ -n "$USB_NET_MISSING" ] && return 1
  return 0
}

# The lease script the DHCP client runs. It writes what the computer gave, and nothing else: no route, no DNS file.
uin_write_script() {
  as_root sh -c 'cat > "$1" && chmod 755 "$1"' sh "$USB_NET_SCRIPT" <<EOF
#!/bin/sh
# Written by RK3326 Studio. Keeps only the address the computer gives.
[ "\${1:-}" = bound ] || [ "\${reason:-}" = BOUND ] || exit 0
gw=\${router:-\${new_routers:-}}
gw=\$(printf '%s' "\$gw" | cut -d' ' -f1)
printf 'ip=%s\nmask=%s\nrouter=%s\n' "\${ip:-\${new_ip_address:-}}" "\${subnet:-\${new_subnet_mask:-}}" "\$gw" > "$USB_NET_LEASE"
EOF
}

# Asks the computer for an address, with the client's own limits (and a 25 second cap when timeout exists).
uin_dhcp() {
  local rc=0 pid
  as_root rm -f "$USB_NET_LEASE" "$USB_NET_LEASES"
  case "$USB_NET_CLIENT" in
    udhcpc)
      uin_timed udhcpc -f -n -q -t 5 -T 3 -i "$USB_NET_IF" -s "$USB_NET_SCRIPT" >/dev/null 2>&1 || rc=$? ;;
    dhclient)
      uin_timed dhclient -1 -sf "$USB_NET_SCRIPT" -pf "$USB_NET_PIDFILE" -lf "$USB_NET_LEASES" "$USB_NET_IF" >/dev/null 2>&1 || rc=$?
      pid=$(as_root cat "$USB_NET_PIDFILE" 2>/dev/null | head -n 1)
      case "$pid" in ''|*[!0-9]*) ;; *) uin_put_line "pid $pid" ;; esac ;;
  esac
  return "$rc"
}

uin_timed() {
  if command -v timeout >/dev/null 2>&1; then as_root timeout 25 "$@"; else as_root "$@"; fi
}

# Sends pings to each test address through the computer, one host route at a time. Each route is removed again.
# Returns 0 when one answered. The route is recorded before it is added, so a failure still takes it back.
uin_probe() { # gateway
  local t
  for t in $USB_NET_TESTS; do
    if [ "$USB_NET_NM" = 1 ]; then
      # NetworkManager gave usb0 its own default route (metric 900), so the ping can leave through usb0 without any route of ours.
      as_root ping -c 1 -W 5 -I "$USB_NET_IF" "$t" >/dev/null 2>&1 && return 0
      continue
    fi
    uin_put_line "hostroute $t"
    if ! as_root ip route add "$t/32" via "$1" dev "$USB_NET_IF" >/dev/null 2>&1; then
      USB_NET_WHY="Could not set a test route to $t."
      return 2
    fi
    if as_root ping -c 1 -W 5 "$t" >/dev/null 2>&1; then
      as_root ip route del "$t/32" dev "$USB_NET_IF" >/dev/null 2>&1
      return 0
    fi
    as_root ip route del "$t/32" dev "$USB_NET_IF" >/dev/null 2>&1
  done
  return 1
}

# Without NetworkManager: the address and the default route are ours, set here.
uin_plain_setup() {
  local ip mask prefix gw
  uin_put_line "up"
  uin_try "The network device would not come up." ip link set dev "$USB_NET_IF" up || return 1
  uin_put_line "script"
  if ! uin_write_script; then uin_fail "The DHCP script could not be written."; return 1; fi
  uin_dhcp
  if ! as_root test -s "$USB_NET_LEASE"; then
    uin_fail "The computer gave no address by DHCP in time. Check its sharing switch, then try again."
    return 1
  fi
  ip=$(uin_lease_value ip); mask=$(uin_lease_value mask); gw=$(uin_lease_value router)
  uin_ipv4 "$ip" || { uin_fail "The computer gave an address that cannot be used."; return 1; }
  prefix=$(uin_prefix "$mask") || { uin_fail "The computer's address had no usable mask."; return 1; }
  uin_ipv4 "$gw" || { uin_fail "The computer gave no router address."; return 1; }
  uin_put_line "addr $ip/$prefix"
  uin_try "The address could not be set on the network device." ip addr add "$ip/$prefix" dev "$USB_NET_IF" || return 1
  if [ -z "$(ip route show default 2>/dev/null)" ]; then
    # No Wi-Fi route: this connection becomes the default route. With Wi-Fi on, its route stays as it is.
    uin_put_line "defaultroute $gw"
    uin_try "The default route could not be set." ip route add default via "$gw" dev "$USB_NET_IF" || return 1
    USB_NET_WHY="Connected. An address on the internet answered through the computer. The handheld uses this connection."
  else
    USB_NET_WHY="Connected. An address on the internet answered through the computer. Wi-Fi keeps its own route."
  fi
  uin_names
  USB_NET_GW="$gw"
  return 0
}

# NetworkManager (dArkOS installs and enables it: bootstrap_rootfs.sh). Used first when it runs. Our connection is made
# in memory only (save no) with a fixed name, so a restart leaves nothing. Nothing else is touched: no other connection,
# no NetworkManager.conf, no restart of the service.
uin_nm_on() {
  command -v nmcli >/dev/null 2>&1 || return 1
  [ "$(as_root nmcli -t -f RUNNING general 2>/dev/null | head -n 1)" = running ]
}

# "Connected" counts an answer from an address in numbers. Games and updates use names, so it is said when those don't work.
uin_names() {
  command -v getent >/dev/null 2>&1 || return 0
  uin_timed getent hosts github.com >/dev/null 2>&1 && return 0
  USB_NET_WHY="$USB_NET_WHY Names such as github.com could not be looked up, so most programs won't reach the internet yet."
}

# Removes our connection by its name, and nothing else. Safe when it is not there.
uin_nm_delete() {
  command -v nmcli >/dev/null 2>&1 || return 0
  as_root nmcli connection down "$USB_NET_NMCON" >/dev/null 2>&1
  as_root nmcli connection delete "$USB_NET_NMCON" >/dev/null 2>&1
  return 0
}

# The state of the USB device as NetworkManager sees it ("connected", "unmanaged", ...). Empty until it is seen.
uin_nm_state() { as_root nmcli -t -f DEVICE,STATE device status 2>/dev/null | sed -n 's/^usb0:\(.*\)$/\1/p' | head -n 1; }
uin_nm_addr() { as_root nmcli -t -f IP4.ADDRESS,IP4.GATEWAY device show "$USB_NET_IF" 2>/dev/null | sed -n 's/^IP4\.ADDRESS[^:]*:\(.*\)$/\1/p' | head -n 1; }
uin_nm_gw() { as_root nmcli -t -f IP4.ADDRESS,IP4.GATEWAY device show "$USB_NET_IF" 2>/dev/null | sed -n 's/^IP4\.GATEWAY:\(.*\)$/\1/p' | head -n 1; }

# Brings usb0 up through NetworkManager: a connection with an automatic address, a route metric worse than Wi-Fi's
# (900), the computer's name service only behind Wi-Fi's (priority 200, Wi-Fi has 100), and a DHCP time limit. A device NetworkManager does not manage is made managed for this start,
# and set back at Stop.
uin_nm_start() {
  local i st addr ip gw
  USB_NET_WHY=""
  uin_nm_delete
  st=$(uin_nm_state); i=0
  while [ -z "$st" ] && [ "$i" -lt "$USB_NET_WAIT" ]; do sleep 1; i=$((i + 1)); st=$(uin_nm_state); done
  [ -n "$st" ] || { uin_fail "NetworkManager does not see the USB device."; return 1; }
  if [ "$st" = unmanaged ]; then
    uin_put_line "nm-unmanaged $USB_NET_IF"
    uin_try "NetworkManager would not manage the USB device." nmcli device set "$USB_NET_IF" managed yes || return 1
  fi
  uin_put_line "nm-connection $USB_NET_NMCON"
  uin_try "NetworkManager would not take the connection." nmcli connection add type ethernet ifname "$USB_NET_IF" con-name "$USB_NET_NMCON" save no autoconnect no ipv4.method auto ipv4.route-metric 900 ipv4.dns-priority 200 ipv4.may-fail yes ipv4.dhcp-timeout 20 ipv6.method disabled || return 1
  if ! uin_timed nmcli connection up "$USB_NET_NMCON" ifname "$USB_NET_IF" >/dev/null 2>&1; then
    uin_fail "NetworkManager refused the connection."
    return 1
  fi
  addr=$(uin_nm_addr); i=0
  while [ -z "$addr" ] && [ "$i" -lt "$USB_NET_WAIT" ]; do sleep 1; i=$((i + 1)); addr=$(uin_nm_addr); done
  [ -n "$addr" ] || { uin_fail "The computer gave no address by DHCP in time. Check its sharing switch, then try again."; return 1; }
  ip=${addr%/*}
  uin_ipv4 "$ip" || { uin_fail "The computer gave an address that cannot be used."; return 1; }
  gw=$(uin_nm_gw)
  USB_NET_GW="$gw"
  if ip route show default 2>/dev/null | sed '/^$/d' | grep -q -v ' dev usb0'; then
    USB_NET_WHY="Connected. An address on the internet answered through the computer. Wi-Fi keeps its own route."
  else
    USB_NET_WHY="Connected. An address on the internet answered through the computer. The handheld uses this connection."
  fi
  uin_names
  return 0
}

# ---- Start. Returns 0 when connected. USB_NET_WHY says what happened (the failed step, or what is connected). ----

uin_start() { # ecm|rndis
  local fn="$1" m t ip mask prefix gw rc
  USB_NET_WHY=""
  # Read again here, before anything is changed: the controller and the DHCP program must be there now.
  USB_NET_UDC=$(uin_first_name "$USB_NET_UDCDIR") || USB_NET_UDC=""
  USB_NET_CLIENT=$(uin_client) || USB_NET_CLIENT=""
  [ -n "$USB_NET_UDC" ] || { USB_NET_WHY="The USB port is not in device mode. Nothing was changed."; return 1; }
  if uin_nm_on; then USB_NET_NM=1; else USB_NET_NM=0; fi
  if [ "$USB_NET_NM" != 1 ] && [ -z "$USB_NET_CLIENT" ]; then USB_NET_WHY="No DHCP program is installed (udhcpc or dhclient), and NetworkManager is not running. Nothing was changed."; return 1; fi
  if [ -e "$USB_NET_STATE" ] || [ -d "$USB_NET_G" ]; then
    # A leftover from an earlier start (the same boot): take it back first, then start again.
    uin_stop
  fi
  [ -e "$USB_NET_NETDIR/$USB_NET_IF" ] && { uin_fail "Another USB network device is already there ($USB_NET_IF). Unplug it, then try again."; return 1; }
  uin_try "The folder for this start could not be made." mkdir -p "$USB_NET_RUN" || return 1
  as_root sh -c ': > "$1"' sh "$USB_NET_STATE" || { USB_NET_WHY="The folder for this start could not be made."; return 1; }
  # The kernel modules: only the ones this start loads are unloaded at Stop.
  for m in libcomposite "usb_f_$fn"; do
    uin_loaded "$m" && continue
    uin_put_line "loaded $m"
    uin_try "The kernel module $m would not load." modprobe "$m" || return 1
  done
  uin_put_line "gadget"
  uin_try "The system would not make the USB gadget." mkdir "$USB_NET_G" || return 1
  uin_try "The system would not set up the gadget." sh -c 'printf "%s\n" "$1" > "$2"' sh 0x1d6b "$USB_NET_G/idVendor" || return 1
  uin_try "The system would not set up the gadget." sh -c 'printf "%s\n" "$1" > "$2"' sh 0x0104 "$USB_NET_G/idProduct" || return 1
  uin_try "The system would not set up the gadget." mkdir "$USB_NET_G/strings/0x409" || return 1
  uin_try "The system would not set up the gadget." sh -c 'printf "%s\n" "$1" > "$2"' sh "rk3326studio-0001" "$USB_NET_G/strings/0x409/serialnumber" || return 1
  uin_try "The system would not set up the gadget." sh -c 'printf "%s\n" "$1" > "$2"' sh "RK3326 Studio" "$USB_NET_G/strings/0x409/manufacturer" || return 1
  uin_try "The system would not set up the gadget." sh -c 'printf "%s\n" "$1" > "$2"' sh "RK3326 handheld" "$USB_NET_G/strings/0x409/product" || return 1
  uin_put_line "function $fn.usb0"
  uin_try "The system would not make the network function ($fn)." mkdir "$USB_NET_G/functions/$fn.usb0" || return 1
  uin_try "The system would not set the MAC address." sh -c 'printf "%s\n" "$1" > "$2"' sh "$USB_NET_DEV_MAC" "$USB_NET_G/functions/$fn.usb0/dev_addr" || return 1
  uin_try "The system would not set the MAC address." sh -c 'printf "%s\n" "$1" > "$2"' sh "$USB_NET_HOST_MAC" "$USB_NET_G/functions/$fn.usb0/host_addr" || return 1
  uin_try "The system would not make the configuration." mkdir "$USB_NET_G/configs/c.1" || return 1
  uin_try "The system would not make the configuration." mkdir "$USB_NET_G/configs/c.1/strings/0x409" || return 1
  uin_try "The system would not make the configuration." sh -c 'printf "%s\n" "$1" > "$2"' sh "RK3326 Studio" "$USB_NET_G/configs/c.1/strings/0x409/configuration" || return 1
  uin_try "The system would not join the network function to the configuration." ln -s "$USB_NET_G/functions/$fn.usb0" "$USB_NET_G/configs/c.1/$fn.usb0" || return 1
  uin_put_line "bound"
  uin_try "The USB port would not start as a device." sh -c 'printf "%s\n" "$1" > "$2"' sh "$USB_NET_UDC" "$USB_NET_G/UDC" || return 1
  t=0
  while [ ! -e "$USB_NET_NETDIR/$USB_NET_IF" ] && [ "$t" -lt "$USB_NET_WAIT" ]; do sleep 1; t=$((t + 1)); done
  [ -e "$USB_NET_NETDIR/$USB_NET_IF" ] || { uin_fail "The network device did not appear after the USB port started."; return 1; }
  t=0
  while ! uin_carrier && [ "$t" -lt "$USB_NET_WAIT" ]; do sleep 1; t=$((t + 1)); done
  uin_carrier || { uin_fail "The computer did not answer over the cable. Turn on its sharing switch (the guide says where), keep the cable in, then try again."; return 1; }
  if [ "$USB_NET_NM" = 1 ]; then
    uin_nm_start || return 1
  else
    uin_plain_setup || return 1
  fi
  uin_probe "$USB_NET_GW"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    USB_NET_WHY="$USB_NET_WHY Nothing is saved. A restart leaves nothing."
    return 0
  fi
  if [ "$rc" -eq 2 ]; then
    uin_fail "$USB_NET_WHY"
  else
    uin_fail "The internet did not answer through the computer. Tried $USB_NET_TESTS. Check that the computer shares its connection, then try again."
  fi
  return 1
}

# Check again while connected: the cable must still carry the link, and an address on the internet must answer.
# On any failure, everything is taken back.
uin_recheck() {
  if ! uin_carrier; then
    uin_fail "The cable came out, or the computer stopped answering."
    return 1
  fi
  # The mode is read from the state, so a Check again in another run of the screen code knows it.
  if as_root grep -q '^nm-connection ' "$USB_NET_STATE" 2>/dev/null; then USB_NET_NM=1; else USB_NET_NM=0; fi
  if uin_probe "$USB_NET_GW"; then
    USB_NET_WHY="Connected. An address on the internet answered through the computer. Nothing is saved. A restart leaves nothing."
    uin_names
    return 0
  fi
  uin_fail "The internet did not answer through the computer. Tried $USB_NET_TESTS."
  return 1
}

# ---- Stop: takes back everything the state file lists, in the reverse order. Safe to run when nothing is started. ----
# Returns 0 when every part is gone. Parts that stay are listed in USB_NET_WHY, and the state stays for the next start.

uin_stop() {
  local lines k v d m
  USB_NET_STOP_WHY=""
  lines=$(as_root cat "$USB_NET_STATE" 2>/dev/null)
  # NetworkManager first: our connection goes by its name, and a device made managed for this start is set back.
  uin_nm_delete
  if printf '%s\n' "$lines" | grep -q '^nm-unmanaged usb0$'; then as_root nmcli device set "$USB_NET_IF" managed no >/dev/null 2>&1; fi
  if [ -z "$lines" ] && [ ! -d "$USB_NET_G" ]; then
    as_root rm -f -- "$USB_NET_STATE" >/dev/null 2>&1
    as_root rmdir "$USB_NET_RUN" >/dev/null 2>&1
    return 0
  fi
  # Host routes, then the default route this start added.
  printf '%s\n' "$lines" | while read -r k v; do
    case "$k" in
      hostroute) as_root ip route del "$v/32" dev "$USB_NET_IF" >/dev/null 2>&1 ;;
      defaultroute) as_root ip route del default via "$v" dev "$USB_NET_IF" >/dev/null 2>&1 ;;
    esac
  done
  printf '%s\n' "$lines" | while read -r k v; do
    case "$k" in
      pid) as_root kill "$v" >/dev/null 2>&1 ;;
      addr) as_root ip addr del "$v" dev "$USB_NET_IF" >/dev/null 2>&1 ;;
    esac
  done
  # Unbind the gadget from the USB port, then take the links and folders away, children first.
  if [ -d "$USB_NET_G" ]; then
    d=$(as_root cat "$USB_NET_G/UDC" 2>/dev/null)
    if [ -n "$d" ]; then as_root sh -c 'printf "\n" > "$1"' sh "$USB_NET_G/UDC" >/dev/null 2>&1; fi
  fi
  if printf '%s\n' "$lines" | grep -q '^up$' && [ -e "$USB_NET_NETDIR/$USB_NET_IF" ]; then
    as_root ip link set dev "$USB_NET_IF" down >/dev/null 2>&1
  fi
  for d in "$USB_NET_G/configs/c.1"/*; do
    [ -L "$d" ] && as_root rm -f -- "$d" >/dev/null 2>&1
  done
  as_root rmdir "$USB_NET_G/configs/c.1/strings/0x409" >/dev/null 2>&1
  as_root rmdir "$USB_NET_G/configs/c.1" >/dev/null 2>&1
  for d in "$USB_NET_G/functions"/*; do
    [ -d "$d" ] && as_root rmdir "$d" >/dev/null 2>&1
  done
  as_root rmdir "$USB_NET_G/strings/0x409" >/dev/null 2>&1
  as_root rmdir "$USB_NET_G" >/dev/null 2>&1
  # Modules this start loaded: the function module first, libcomposite last.
  for m in usb_f_ecm usb_f_rndis libcomposite; do
    if printf '%s\n' "$lines" | grep -q "^loaded $m\$" && uin_loaded "$m"; then
      as_root rmmod "$m" >/dev/null 2>&1
    fi
  done
  if [ -d "$USB_NET_G" ]; then
    USB_NET_STOP_WHY="Some parts could not be taken back: the USB gadget is still there. They go at the next start or restart."
    return 1
  fi
  as_root rm -f -- "$USB_NET_LEASE" "$USB_NET_SCRIPT" "$USB_NET_PIDFILE" "$USB_NET_LEASES" "$USB_NET_STATE" >/dev/null 2>&1
  as_root rmdir "$USB_NET_RUN" >/dev/null 2>&1
  USB_NET_STOP_WHY="Stopped. Everything was taken back."
  return 0
}

# ---- The screen. Off until the person chooses it. Leaving the screen, Stop, and every failure take everything back. ----

screen_use_computer_internet() {
  local fn choice
  ui_yesno "Use the computer's internet for this start? Nothing is saved. A restart leaves nothing. Not tried on a real handheld yet." no || return 0
  choice=$(ui_menu "Which computer is it? B goes back." "Mac or Linux" "Windows") || return 0
  case "$choice" in
    "Mac or Linux") fn=ecm ;;
    Windows) fn=rndis ;;
    *) return 0 ;;
  esac
  if ! uin_check "$fn"; then
    # A long list scrolls in a text box, so no part of it is cut off on the screen.
    box="$FS/dev/shm/rk3326-studio-usb-missing.txt"
    mkdir -p "$FS/dev/shm" 2>/dev/null
    { printf '%s\n\n%s\n\n%s\n' "This handheld cannot share the computer's internet yet. These parts are missing:" "$USB_NET_MISSING" "Nothing was changed."; } > "$box"
    ui_textbox "Missing parts" "$box"
    rm -f -- "$box"
    return 0
  fi
  ui_msg "Turn on the computer's sharing switch first. The guide says where it is. Then press OK, and keep the cable in."
  if ! uin_start "$fn"; then
    uin_stop >/dev/null 2>&1
    ui_msg "Not connected. $USB_NET_WHY"
    return 0
  fi
  while true; do
    choice=$(ui_menu "$USB_NET_WHY B also stops it. Not tried on a real handheld yet." "Check again" "Stop") || break
    case "$choice" in
      "Check again")
        # A failed check has already taken everything back, and says which part failed.
        if ! uin_recheck; then ui_msg "Not connected. $USB_NET_WHY"; return 0; fi ;;
      Stop) break ;;
    esac
  done
  uin_stop
  ui_msg "$USB_NET_STOP_WHY"
  return 0
}

screen_entry "Use the computer's internet" screen_use_computer_internet
