# Issue forms and field IDs

The forms live in [`.github/ISSUE_TEMPLATE/`](../../.github/ISSUE_TEMPLATE/):

- `bug-report.yml`: something is broken.
- `device-report.yml`: tell us about a handheld (the DTB form).
- `feature-request.yml`: an idea or request.
- `config.yml`: turns off blank issues and links to general help.

The pull request checklist is [`.github/pull_request_template.md`](../../.github/pull_request_template.md).

## Field IDs other code may rely on

A pre-filled link (for example from the app, see #92) sets fields by their `id`. Changing an ID breaks those links, so keep these stable.

| Form | Field `id` | What it holds |
| --- | --- | --- |
| Device report | `device_name` | What the handheld was sold as |
| Device report | `seller` | Where it was bought (shop or site only) |
| Device report | `dtb_files` | Names of the `.dtb` files on the card, one per line |
| Device report | `dtb_sha256` | SHA-256 of each `.dtb` file, one per line. This is the ID to use for a screen file's hash |
| Device report | `board_marking` | Name printed on the circuit board |
| Device report | `firmware` | System on the handheld (dropdown) |
| Device report | `screen_status` | Does the screen work with this card (dropdown) |
| Device report | `sound_status` | Does the speaker work (dropdown) |
| Device report | `extra` | Anything else |
| Bug report | `what_happened` | Expected and actual result |
| Bug report | `steps` | Steps to make it happen |
| Bug report | `app_version` | App version |
| Bug report | `computer` | Computer system (dropdown) |
| Bug report | `handheld` | Handheld name |
| Bug report | `firmware` | System on the handheld (dropdown) |
| Bug report | `extra` | Anything else |
| Feature request | `problem` | The problem, before the idea |
| Feature request | `idea` | The suggested idea |
| Feature request | `help` | Would you like to help (dropdown) |

Rules for editing a form:

- Do not rename or reuse an `id`. Add a new `id` for a new question.
- An `id` belongs to one form only. Bug report and device report both have `firmware`, which is fine because they are separate forms.
- Dropdown choices may be added at the end. Do not remove one that old reports might use.
- Check the YAML still parses after an edit (see the work log for the command used).
- Labels named in a form must already exist in the repository, or GitHub will not apply them.

## Things the forms ask people not to send

Games, BIOS files, passwords, Wi-Fi names and Wi-Fi passwords, and personal information. The same warning is at the top of each form.
