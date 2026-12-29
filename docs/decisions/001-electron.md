# 1. Build the app with Electron

**Decided:** December 2026, by the maintainer. Issue: [#114](https://github.com/go2max/rk3326-studio/issues/114)

## Why

We compared the two leading options:

| | Electron | Tauri |
|---|---|---|
| Languages | TypeScript throughout | TypeScript for screens, Rust for the rest |
| Who can help | Many hobby developers know it | Fewer people know Rust |
| Download size | Large | Small |
| Looks the same on every computer | Yes, it brings its own browser | Mostly, it uses the computer's |
| Writing to raw disks | Needs a separate helper | Needs administrator rights too, but Rust suits it |

This project depends on volunteers, so we chose the one more people can work on.

## What we give up

- Downloads will be large.
- Flashing a card ([#25](https://github.com/go2max/rk3326-studio/issues/25)) needs administrator rights. The app itself should never run with them. That work belongs in a small, separate helper that does one job and repeats the safety checks itself.

## Not proven yet

- Drive detection on Windows and macOS has only been tested with made-up data, not real cards.
- We haven't built the flashing helper.

## How the code is arranged

| Folder | What's there |
|---|---|
| `src/core` | Finding drives, safety checks and reading cards. No Electron here, so it can be tested alone |
| `src/main` | Opens the window and answers its requests |
| `src/preload` | The short list of things the window may ask for |
| `src/renderer` | What people see |
| `data` | Lists anyone can edit, such as console names |
| `test` | Tests, using a pretend card |

The window never handles file paths or touches the disk. It can only make the requests listed in `src/preload`.
