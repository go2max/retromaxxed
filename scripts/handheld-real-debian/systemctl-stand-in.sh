#!/bin/sh
# RK3326 Studio: stand-in for systemctl, used ONLY inside the real-Debian test container.
# systemd cannot run as PID 1 in that container (no system bus on the test host), so the real systemctl cannot
# talk to a manager. This stand-in does what the handheld scripts ask of it, the way systemd does on disk:
#   enable / disable   add or remove the link in <target>.wants/ made from the unit's [Install] WantedBy=
#   is-enabled         "enabled" (exit 0) when such a link exists, otherwise "disabled" (exit 1)
#   ssh.service        start, restart, stop and is-active run the real sshd, with its pid file in /run/sshd.pid
#   other units        start, stop, restart do nothing; is-active answers "inactive" (exit 3)
#   daemon-reload      does nothing
# Every call is written to /rk3326-shimlog/calls.txt, which is a folder outside the test system.
UNIT_DIR=/etc/systemd/system
LOG=/rk3326-shimlog/calls.txt
[ -d /rk3326-shimlog ] && printf '%s\n' "$*" >> "$LOG"

cmd="$1"; [ $# -gt 0 ] && shift
# Options systemctl takes and the scripts use: -q and --no-block etc. are ignored.
units=""
for a in "$@"; do case "$a" in -*) ;; *) units="$units $a" ;; esac done

wants_links() { # unit: prints the link paths
  for d in "$UNIT_DIR"/*.wants; do
    [ -e "$d/$1" ] || [ -L "$d/$1" ] && printf '%s\n' "$d/$1"
  done
  return 0
}

case "$cmd" in
  daemon-reload|reload) exit 0 ;;
  start|restart|stop|is-active)
    case " $units " in *" ssh.service "*) ;; *) [ "$cmd" = is-active ] && exit 3; exit 0 ;; esac
    PIDF=/run/sshd.pid
    ssh_running() { [ -s "$PIDF" ] && kill -0 "$(cat "$PIDF")" 2>/dev/null; }
    case "$cmd" in
      is-active) ssh_running && exit 0; exit 3 ;;
      stop) ssh_running && kill "$(cat "$PIDF")"; rm -f "$PIDF"; exit 0 ;;
      start|restart)
        ssh_running && { kill "$(cat "$PIDF")"; sleep 1; }
        mkdir -p /run/sshd
        /usr/sbin/sshd -o PidFile="$PIDF" || exit 1
        exit 0 ;;
    esac ;;
  enable)
    rc=0
    for u in $units; do
      unit="$UNIT_DIR/$u"
      if [ ! -f "$unit" ] || [ -L "$unit" ]; then echo "Failed to enable unit: Unit file $u does not exist." >&2; rc=1; continue; fi
      for t in $(sed -n 's/^WantedBy=//p' "$unit"); do
        mkdir -p "$UNIT_DIR/$t.wants" || { rc=1; continue; }
        ln -sfn "$unit" "$UNIT_DIR/$t.wants/$u" || rc=1
      done
    done
    exit $rc ;;
  disable)
    for u in $units; do
      for l in $(wants_links "$u"); do rm -f -- "$l"; done
    done
    exit 0 ;;
  is-enabled)
    u=$(echo $units | cut -d' ' -f1)
    if [ -n "$(wants_links "$u")" ]; then echo enabled; exit 0; fi
    echo disabled; exit 1 ;;
  *) echo "systemctl stand-in: $cmd is not used by RK3326 Studio" >&2; exit 1 ;;
esac
