# Two requests only the owner can send

Both cost nothing. Neither has been sent. Write the answer into this file when it comes.

## 1. ScreenScraper: may the app use the game database? (issue #52)

**Where:** the forum on [screenscraper.fr](https://www.screenscraper.fr/). Their [page for programmers](https://www.screenscraper.fr/webapi2.php) says to introduce the program there and ask for the login. Read on 31 December 2026.

**What to write:**

> Bonjour,
>
> Je développe RetroMaxxed, une application libre et gratuite (GPL-3.0) pour gérer les cartes SD des consoles portables RK3326 (R36S et similaires) : https://github.com/go2max/retromaxxed
>
> J'aimerais que les utilisateurs puissent, avec leur propre compte ScreenScraper, récupérer les images et les informations de leurs jeux. L'application respecterait les quotas et le nombre de requêtes simultanées de chaque compte.
>
> Le code étant public, un mot de passe développeur ne peut pas y rester secret. Comment souhaitez-vous que cela soit géré pour un logiciel libre ? Pourriez-vous m'accorder un accès développeur ?
>
> Merci pour votre travail !

In English: who we are, that people would use their own account, that we keep to its limits, and how they want an open program to handle the developer password, which can't be kept secret in public code.

**After a yes:** never put the password in the repository, an issue or a chat. Issue #52 is then built the way they ask.

## 2. SignPath Foundation: free signing for Windows (issue #339)

**Where:** [signpath.org/apply](https://signpath.org/apply). Their [conditions](https://signpath.org/terms), read on 31 December 2026:

| They ask for | We |
|---|---|
| An open-source licence, no closed parts | GPL-3.0 |
| Released already, described on its download page | yes, 1.0.0 |
| Built from source in a way they can check | GitHub Actions, `release.yml` |
| Two-step sign-in on GitHub for everyone in the team | **the owner checks this first** (GitHub, Settings, Password and authentication) |
| A page called "Code signing policy", linked from the project's front page and the download page | [the page](../code-signing-policy.md), linked in the README; the release text gets the link with the next version |
| Ways to uninstall | the Windows installer brings one |
| Each release approved by hand | the owner publishes each release already |

**Good to know:** the certificate names SignPath Foundation as the publisher, not us. They may say no, or ask for more people to use the app first.

**What to write, where the form asks for a description:**

> RetroMaxxed is a free, open-source desktop app (GPL-3.0) that looks after the SD cards of RK3326 retro handhelds such as the R36S: backups, saves, games and settings, with preview and undo for every change. Built with Electron on GitHub Actions from https://github.com/go2max/retromaxxed. Our code signing policy: https://github.com/go2max/retromaxxed/blob/main/docs/code-signing-policy.md

**On a Mac** signing needs a paid Apple account (99 dollars a year). The owner decided against costs, so the [steps for the first start](../guide/first-start-mac.md) stay.
