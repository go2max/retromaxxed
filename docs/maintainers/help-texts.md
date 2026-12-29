# Help texts: format

The Help tab, the links to it and the web guide all read the same files: `data/help/*.json`. One file holds a list of
entries. Each file is read by `src/core/help.ts`, which is strict: if one entry is wrong, the whole file is refused and
the problems are listed in plain sentences. Nothing is guessed or cleaned up.

## One entry

| Field | Type | Rule |
|---|---|---|
| `id` | text | Lower-case letters and digits, joined by single hyphens. Up to 60 characters. Unique across all files. |
| `kind` | text | `word`, `job` (a "How do I…?" task) or `problem` (something the person sees). |
| `title` | text | One short line, up to 60 characters. |
| `also` | list of text | Other words people type, e.g. "memory card". Up to 12, each up to 60 characters. |
| `short` | text | One or two sentences, **at most 200 characters**. Shown on the small card. |
| `body` | list of blocks | 1 to 24 blocks. A block is `{"type":"p","text":"…"}` (a paragraph) or `{"type":"list","items":["…"]}`. |
| `where` | text or `null` | The id of a page or tool in the app, or `null` when there is no single place. Pages are listed in `src/core/help-pages.ts`; tools are the ids in their `tool.tsx`. "Open this page in the app" works for the card's tabs and tools. |
| `links` | list of ids | Other entries this one points to. Each must exist. Up to 12. Never its own id. |
| `outside` | list | Optional. Up to 4 items `{"label":"…","url":"https://…"}`. Only addresses that start with an allowed prefix (see `HELP_OUTSIDE_PREFIXES` in `src/core/help.ts`). Shown as an extra, marked as outside, opened in the browser after a click. |
| `tried` | `yes` or `no` | Has this been tried on a real handheld? Say `no` unless it has. |

## Rules for the words

- Plain words, short sentences. Say what it is for someone who has never heard of it, then why it matters here.
- No HTML, no markup, no links inside text. Use `links` and `outside` instead.
- Nothing promised that the app cannot do.
- "Not tried on a real handheld" is shown where `tried` is `no`.
- No game files, BIOS files, or names of sites that offer them.
- Never write anything that looks like a password or key.

## Example

See `data/help/start.json` for five real entries (a word, a job, a problem).

## Checks

`test/help-reader.test.ts` reads every file in `data/help/`. It checks the format, that ids are unique, that every
link leads to an entry, and that every page and tool has an entry (the missing ones are printed).
