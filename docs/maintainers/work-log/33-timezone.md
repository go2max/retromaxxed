# Time zone on the handheld (issue 33)

## What it does

The Handheld tab has a "Time zone" section. "Leave as it is" is the default. "Choose a time zone" shows a searchable
list of zones. The computer's own zone is a button, never picked for the person. Saving writes `timezone=` into
`settings.conf`.

At each start, `boot.sh before` makes `/etc/localtime` link to `/usr/share/zoneinfo/<zone>`, unless it already does.

## Files

- `src/core/handheld.ts`, `handheld-types.ts`, `src/main/handheld.ts`: read, write and check the zone.
- `src/renderer/src/handheld/` (HandheldTab, handheld.css, useHandheld): the section.
- `handheld/payload/boot.sh`: `zone_name_ok`, `apply_timezone`, undo kinds `link` and `replaced`.
- `docs/handheld-helper.md`; tests in `test/handheld*.test.ts`.

## Decisions

- **How dArkOS sets it:** its build runs `ln -sf /usr/share/zoneinfo/America/New_York /etc/localtime`
  ([finishing_touches.sh](https://github.com/christianhaitian/dArkOS/blob/master/finishing_touches.sh)). Its menu
  script [scripts/timezones](https://github.com/christianhaitian/dArkOS/blob/master/scripts/timezones) only reads that
  link. So the app does the same. I did not find where the menu writes it, and did not use `/etc/timezone` or `timedatectl`.
- **Name checks:** letters, digits, `_ + - /`; no leading `/` or `-`; no `..` or `//`; a plain file under the zone
  folder, no link on the way. A bad name leaves the zone alone and writes a note. The name is not echoed.
- **Undo:** a link is journaled with its target; with no link there, undo removes ours. A plain file is copied to
  `var/lib/rk3326-studio/originals/` first. Undo restores it even if someone changed the zone by hand since.
- **Keyboard layout: dropped.** The app writes no keyboard setting, and the two dArkOS scripts above set none. I did not
  read every dArkOS script, so this is "nothing found", not "checked everywhere".
- **Clock note:** "no clock battery" is from a comment in `boot.sh`. Not checked on hardware.

## Not done or not tested

- Not run on a real handheld; tests use a fake root. Not checked: whether EmulationStation reads the link at its start.

## If this breaks, look at

- `apply_timezone`, `zone_name_ok` and the `link)` undo in `boot.sh`; `parseFull` in `src/core/handheld.ts`.
- `handheld-changes.txt` on the card: says when and why the zone was left alone.
