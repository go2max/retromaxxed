# Code signing policy

The downloads are **not signed yet**. This page says how signing will work once a certificate is there. The conditions of the free programme we want to use ask for such a page.

- Only files built by this project's own [release workflow](../.github/workflows) from its own source are signed.
- Each release is approved by hand before it is signed.
- **Committers, reviewers and approvers:** the owner of the repository, [go2max](https://github.com/go2max). Changes by anyone else go through a pull request that the owner reviews.

## Privacy

The app has no account, no tracking and no statistics. It contacts other computers only for these things:

- **Updates:** it asks GitHub for the newest version. This can be turned off in Settings.
- **Safe files:** if you turn it on with your own key, checksums go to VirusTotal. [What is sent](safe-files.md).
- **Things you press yourself:** game pictures, a system to download, a link that opens in your browser.
- **Your own handheld,** if you connect it.

The website is separate: it counts visits with Google Analytics. Its [privacy page](https://retromaxxed.com/privacy.html) says what that means.

Every download has a checksum beside it on the releases page, signed or not.
