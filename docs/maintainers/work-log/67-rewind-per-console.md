# 67: Rewind for older consoles

**What it does.** Turns rewind on for NES, SNES, Game Boy and Mega Drive only. It does this with RetroArch's own
per-core override files, one for each core, in each RetroArch folder (32-bit and 64-bit). Rewind is never turned on
for everything in `retroarch.cfg`. The buffer can be 10, 20 or 50 MB. Fast-forward speed and the global rewind switch
were already in #66 and are not changed here.

**Files.**
- `handheld/payload/boot.sh`: a section "Rewind for older consoles" (before the screensaver section), the journal
  kinds `ovnew` and `ovold`, and the `mkdir` allowance for folders under `/home/ark/.config/`.
- `data/handheld-settings.json`: two entries, `rewind_cores` (on/off) and `rewind_buffer` (10, 20, 50).
- `src/core/handheld-catalogue.ts`: the file name `rewind_core`, which has no paths of its own.
- `test/handheld-rewind-boot.test.ts`: 11 fake-root tests. `test/handheld-settings.test.ts`: list updated.

**Decisions and why.**
- The override folder is read from each `retroarch.cfg`. Empty or `default` means `config` next to it. RetroArch's
  source (configuration.c, platform_unix.c) builds `<config dir>/<core>/<core>.cfg` this way.
- Core names are the info-file corenames: FCEUmm, Snes9x, Gambatte, Genesis Plus GX. No other core is offered.
- A file we made is removed only while it is unchanged. A file we changed is put back from a copy only while it is
  unchanged. Otherwise the file is left alone and the journal entry is dropped.
- A buffer above 1000 in `retroarch.cfg` is read as a different unit. The buffer is then left alone, with a note.

**Not done or not tested.**
- No real handheld test. The 50 MB choice is not tested on a device, and the label says so.
- The `--appendconfig` that dArkOS may pass to a core was not checked. If it sets rewind, it wins over these files.
- The Handheld tab screenshots were not taken in this run.
- The system folder names (`nes`, `snes`, ...) are not used. The override files are keyed by core name only.

**If this breaks, look at.** `rewind_write` and `apply_rewind_overrides` in `boot.sh`, and the `ovnew` and `ovold`
cases in `undo_entry`. A wrong path shows up in `handheld-changes.txt` on the card.
