# Wi-Fi adapter list

The **Will this Wi-Fi adapter work?** tool reads one file, `data/wifi-adapters.json`. It works offline.

## What an answer means

- **Listed as supported by _system_.** A driver for this system's firmware lists the adapter's USB ID. Each answer names its source and the firmware it was read from. A driver in the list does not prove that one adapter works.
- **Driver not found in what we checked.** The drivers we checked for that system do not list the ID. Only the entries we have checked can give this answer.
- **Unknown.** The list has nothing for this ID or name. This does not mean the adapter won't work.

Names are never proof. The same product name is often sold with different chips, so the USB ID is what counts. The chip is stored exactly as the driver names it, because one name such as RTL8188 covers chips that need different drivers.

## The file

- `sources`: one entry per place a claim came from. Keep the link to a fixed commit or page, and the date you read it.
- `adapters`: one entry per USB ID and source. `result` is `listed` or `not-found`.

Only add an ID that you read from a driver's own table or a project's list. Never add one from memory. Copy the product name only when the table gives one, and leave `name` as `""` otherwise.

Every edit is checked by `test/wifi-adapters.test.ts`, which runs `checkAdapterData` on the real file. It catches a wrong ID format, an unknown or misspelt field, a source with no entry, an `http` link, a date that is not a real day, and a duplicate. Run `npm test` before you open a pull request.

## Example entry

```json
{ "id": "0bda:8179", "name": "", "chipset": "RTL8188E", "driver": "8188eu", "source": "darkosen-r36-modules", "result": "listed" }
```

## Out of scope

- Reading the adapters plugged into the computer.
- Installing drivers on the handheld.
- Setting up the Wi-Fi password (#31).
