# Community DTB signature list

A DTB is the small file on the card's boot partition that tells the system which screen and parts a handheld has.
This list maps the SHA-256 of a DTB file to the board and screen it came from. The app uses it to say
"this file is known" in the Hardware tab. It never changes anything on the card.

The list ships empty until someone can point to a public source that states the hash itself.
An empty list is correct. It is not a fault.

## File

`data/dtb-signatures.json`

```json
{
  "version": 1,
  "entries": [
    {
      "sha256": "64 lower-case hex characters",
      "file": "the file name the source gives",
      "board": "the board the source names",
      "screen": "the screen or panel the source names",
      "system": "the system image the source names",
      "source": "https://… a public page that states this hash",
      "confirmed_by": "who checked it on hardware"
    }
  ]
}
```

Every field is required. Each is a short text, up to 200 characters.

## Rules for an entry

- Only add a hash you can see written in a public source. Do not compute it from a file you were sent.
- Never guess a board or screen. If the source does not say, do not add the entry.
- `source` must be an `https` link.
- One hash appears once. If two devices ship identical files, that is a question for a maintainer, not a second entry.
- `file` is for people to read. The app never matches on it. A file name alone is never a match.

## How the app reads it

- `src/core/dtb-signatures.ts` checks the shape. A bad list is refused with a plain message, and no file is matched.
- A file's bytes are hashed and looked up. The answer is one of:
  - **known**: the hash is in the list. The Hardware tab shows the board and screen.
  - **unknown**: the file is readable and not listed yet. This is normal.
  - **unreadable**: the file is empty, cut off or not a device tree. The app says it could not tell.

## Checks

`test/dtb-signatures.test.ts` checks every entry in `data/` (hash format, every field, https source, no repeated
hash) and tests the lookup with made-up entries that live only in the test file.

## Adding an entry

1. Find a public page that states the SHA-256 of the file and names its board and screen.
2. Add an object to `entries` with every field above.
3. Run the tests. A malformed hash, a repeated hash or a non-https source fails them.
4. Open a pull request. Say which page states the hash, and who checked the file on hardware.
