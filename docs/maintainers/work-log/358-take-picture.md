# 358: take one picture of the handheld's screen

**What it does.** On the Wi-Fi tool's new "Screen picture" tab, one button takes one picture of the handheld's screen.
The app checks the paired handheld first, sends a small Python reader over the existing SSH link (`sudo -n python3 -I -`),
and shows the picture. "Turn" re-reads with a quarter turn added; "Save as PNG" writes it where the person chooses.
Nothing is written on the handheld, nothing is kept on the card, nothing is sent.

**Files.**
- `handheld/screen-reader.py`: the reader (standard library only). Reads DRM planes, takes the topmost covering plane, maps its buffer, prints a JSON header and the raw frame. Changes nothing.
- `src/core/handheld-screen-reader.ts`: header check, reader refusals in plain words, picture from the output, the real ssh run.
- `src/main/tools/handheld-wifi-saves.ts`: actions `screen-take` and `screen-save`; the last picture is kept in memory for 10 minutes only.
- `src/renderer/src/tools/handheld-wifi-saves/screen-part.tsx` (+ tab in `tool.tsx`, styles in the css file).
- `data/help/wifi-saves.json`: one help entry. `test/handheld-screen-reader.test.ts`, `test/handheld-screen-tool.test.ts`.

**Decisions and why.**
- Python over SSH on stdin: nothing to install or leave on the handheld; dArkOS ships python3 and `ark` has passwordless sudo (public sources, not checked on a device).
- The reader never becomes DRM master and makes no mode set. It asks only for GETFB2 (falls back to GETFB on kernel 4.4, labelled as linear), and refuses non-linear modifiers, unknown formats, mirrored or double-turned planes.
- Turn is a button, not a guess: the plane's rotation sets the first turn; the panel's mounting is unknown.
- Blended planes: the picture is the topmost covering plane, and the app says so.
- Black pictures are refused with a sentence, not shown.

**Not done, not tested.**
- Not run on a real handheld. Mac and Windows not checked. No live view, no buttons from the computer.
- The reader's kernel side is tested against a fake ioctl layer only; real GETFB2 on the handheld is unverified.
- Struct sizes and ioctl numbers were counted by hand from the uapi headers and checked by tests.

**If this breaks, look at** `ROTATIONS` and `_framebuffer` in `handheld/screen-reader.py`, and `pictureFromOutput` in `src/core/handheld-screen-reader.ts`.

**PR text (not opened: one review of the finished branch).**

| Done when | Status |
|---|---|
| One picture of the menu and of a running game arrives from a real handheld | Needs a real device (#305) |
| Live view runs at a usable rate, numbers written down | Not in this step |
| Without the start on the handheld, nothing can be seen from outside | Not met yet: the read runs only on the button; the test only covers the path |
| Works on Mac, Windows and Linux | Linux only here; Mac and Windows need a check (#305) |

Tested: header parsing, refusals in words, reader sizes and request numbers, the reader against a fake ioctl layer (incl. a broken rotation check that fails one test), the real local sshd path with a fake reader, the tool actions, house tests, tsc, build.
Pictures: `work/358b/screen-light1080.png`, `work/358b/screen-dark640.png` (the tab with no handheld: the button and text only).
