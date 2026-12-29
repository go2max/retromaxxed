# 31: Known Wi-Fi networks
## What it does

- **Keep this network on this computer** (a tick, off by default) sealed by the system's key store (Electron `safeStorage`) into `known-networks.bin` in the app's data folder. Refused with one sentence when the key store is off, or on Linux when the backend is `basic_text`. The card is still written.
- **Kept networks**: names and dates only, newest used first. "Use for the next card" fills the form with a kept marker; the main process fills the password in. "Forget" and "Forget all" ask first.
## Files

- `src/core/known-networks.ts`: the store. Sealing goes through an injected `KeyVault`.
- `src/main/known-vault.ts`: Electron glue (safeStorage, data folder).
- `src/main/tools/wifi-file.ts`: actions `known`, `check`, `write`, `forget`, `forgetAll`. A kept network is named by id.
- `src/renderer/src/tools/wifi-file/tool.tsx`: list and tick.
- `test/known-networks.test.ts`: 16 tests, fake key store (bytes XORed, so text never shows on disk).
## Decisions

- One sealed file for the whole list. Simpler to replace and check.
- A file the key store can't open, or that isn't a valid list, is moved aside under a dated name. Nothing is deleted.
- An unreadable file shows "unreadable", never "none".
- Keeping happens after the card write, so it can't undo it.
## Tested

- Kept bytes never contain the password or the name.
- No key store: nothing kept, no file made, reason given.
- Damaged and unopenable files set aside with bytes intact.
- Odd names (accents, emoji, `#`, `&`, `'`, Japanese) kept exactly; a double quote is refused.
- Window never gets a password: every answer and ledger record checked. Leaking it on purpose failed 2 tests.
- Real app, 1080 light and 640 dark: the screen and the "no key store" sentence. Kept rows were not seen in the real window (no key store under the virtual display). Real Windows and macOS key stores not tried.
## Not done

- **Reading the computer's saved Wi-Fi password (not built).**
  - macOS: `security find-generic-password` asks the keychain; a prompt each time. Any app can ask. Recommend: only on a button press with the system prompt accepted.
  - Windows: `netsh wlan show profile name="…" key=clear` prints the key. Needs an explicit question; output must never reach logs.
  - NetworkManager: `nmcli -s -g 802-11-wireless-security.psk connection show "…"`. Recommend: only on a clear yes, never written to disk.
- **Several networks at once (not built).** The importer takes one network per file, per the public FAQs. Recommend one at a time, checked on a real handheld first.
## If this breaks, look at

- List empty or wrong: `KeptStore.list` and `parseList` in `src/core/known-networks.ts`.
- Tick off or "no key store": `electronVault.problem` in `src/main/known-vault.ts`.
- Password reached the window: `known`, `check`, `write` in `src/main/tools/wifi-file.ts`.
