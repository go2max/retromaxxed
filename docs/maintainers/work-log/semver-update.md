# A newer semver for the updater and the installer builder

## What it does
- Moves the copies of `semver` inside `electron-updater` and `app-builder-lib` from 7.7.4 to 7.8.6. This clears GitHub's alert about slow version checks.

## Files
- `package.json` (`overrides`), `package-lock.json`.

## Decisions and why
- Both packages ask for `semver ~7.7.3`, also in their newest stable release, so the newer version needs an override. Remove the override when electron-builder 27 is stable: it asks for `~7.8.6`.
- The alerts for `tar` and `minimatch` stay open. Their fixes are only in `tar` 8 and `minimatch` 11, which change how they behave, and electron-builder 26 asks for the older ones. They run only while installers are built, never in the app.

## Not tested
- An update from an installed older version.
