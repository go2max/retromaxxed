# 154: Borders around games (RetroArch overlays)

## What it does
The Handheld tab's Borders section: for one console, choose a PNG the size of the card's screen (640 by 480 or 480 by
320) with a clear middle, checked against the card's screen and saved shape (Original or Sharp pixels). If the shape
changes later, the page says so, and "Check it again" re-checks the card's copy.

## Files
- `src/core/border.ts`: screens, shapes, checks, game box per shape, .cfg text, list rows.
- `src/core/border-card.ts`: borders.txt, card copies, recheck. `src/main/handheld.ts`: screen, shape, pick, save.
- `src/renderer/src/handheld/Borders.tsx`: the section.
- `handheld/payload/boot.sh`: `border_row_ok`, `border_png_ok`, `apply_borders`.
- Tests: `test/border.test.ts`, `test/handheld-borders-boot.test.ts`, `test/border-png.ts`.

## Decisions and why
- The screen is the card's own (card-screen.ts). If the card does not say, the page asks: 640 by 480 or 480 by 320.
- The shape is the card's saved choice. "Leave as it is" is not guessed: the page asks for Original or Sharp pixels.
  Fill the screen leaves no room for a border, so it is refused.
- Game box: Original = native size fitted and centred; Sharp pixels = whole steps; fill = screen.
- borders.txt rows are "Core<TAB>WxH<TAB>shape", checked for size on the handheld. A file already there is never replaced.

## Not done or not tested
- Not on a real handheld: the picture may not line up with the clear middle.
- The handheld checks the size only; the desktop app checks the shape.
- Preview is a grey box. Checked in the app on the sample card (screen asked), Snes9x only.

## Done when (text for the pull request)
| Line | Status | Test |
| --- | --- | --- |
| Overlay for one console appears there only | met (fake root) | "a border for one console is copied..." |
| Off removes it on the next start | met (fake root) | "off (the console leaves the list)..." |
| Wrong-sized image warns before install | met: refused with the needed size | "a wide 320 by 240..." |
| 480 by 320 and 640 by 480 both work | met for checks and handheld copy | "on 480 by 320..." |
| Missing image refused | met for damaged files | "a file that is not a PNG is refused" |
| Preview matches a real screen | needs a real device (#305) | not met |

## If this breaks, look at
- Refusals: `checkBorder` (border.ts) must agree with `border_png_ok` / `border_row_ok` (boot.sh).
- Screen or shape wrong: `cardBorderScreen`, `borderBounds` (src/main/handheld.ts), `cardScreenSize`.
- Override keys: `apply_borders` and `overlay_cfg_path_ok` in boot.sh.
