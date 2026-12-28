# 98: Issue and pull request templates

## What it does
Checks and completes the GitHub forms for bug reports, device reports (DTB), and feature requests, plus the pull request checklist. Adds a Wi-Fi name and password warning to every form, two checks to the pull request checklist (work-log note and title form), and a page that lists the field IDs.

## Files
- `.github/ISSUE_TEMPLATE/bug-report.yml`: warning text now also names Wi-Fi names and passwords.
- `.github/ISSUE_TEMPLATE/device-report.yml`: same warning, added under the intro.
- `.github/ISSUE_TEMPLATE/feature-request.yml`: warning added (it had none).
- `.github/pull_request_template.md`: two checklist items.
- `docs/maintainers/issue-forms.md`: new. Lists the form files and the field IDs that other code may rely on.
- `docs/maintainers/work-log/98-issue-pr-templates.md`: this note.

## Decisions and why
- The DTB hash field keeps its existing ID, `dtb_sha256`. Changing it would break any pre-filled link, and #92 can use it from the start.
- The forms already had required fields, "I don't know" choices, and `config.yml` with blank issues off. These were left as they were.
- The PR checks are plain checkboxes. The title is also checked by `.github/workflows/pr-title.yml`. Nothing checks the work-log note, so a maintainer looks for it.

## Not done or not tested
- Not checked on GitHub's "New issue" page. That needs a push and a look in the browser. Check it after merge.
- No test was added. Forms were checked once with PyYAML (`python3 -c "import yaml; ..."`) because no YAML parser is in the Node packages.
- The DTB form asks for SHA-256 values but the app cannot compute them yet (#92).

## If this breaks, look at
- A form fails to show on GitHub: the YAML is invalid. Run the parse command below on the file that changed.
- A pre-filled link from the app stops working: a field `id` was renamed. See the table in `docs/maintainers/issue-forms.md`.

Parse check:
`python3 -c "import yaml,sys; [yaml.safe_load(open(f,encoding='utf-8')) for f in sys.argv[1:]]; print('ok')" .github/ISSUE_TEMPLATE/*.yml`
