# Run RetroMaxxed without installing it

RetroMaxxed can be run straight from a download. You do not need Node.js or any other tool. Nothing in these downloads is signed by a known developer (see the warnings below), so Windows and macOS will show a warning the first time you open them.

## Download

The downloads are built by the **Package** workflow in GitHub Actions.

1. Sign in to GitHub. Downloads are only offered to signed-in people.
2. Open the repository's **Actions** tab, then **Package** in the list on the left.
3. Open the newest run that finished successfully. A green tick means all three systems built and started their app.
4. At the bottom of the run page, under **Artifacts**, download the one for your system:

| Your computer | Download | What to do with it |
| --- | --- | --- |
| Windows | `RetroMaxxed-Windows` | The `.exe` is the portable app: run it, no install. The `.zip` holds the same app in a folder. |
| Mac | `RetroMaxxed-macOS` | Unzip it, then the `.zip` inside holds the app. Use the **arm64** file for Apple silicon (Apple menu, About This Mac, shows "Chip Apple M…") and the **x64** file for Intel Macs. |
| Linux | `RetroMaxxed-Linux` | The `.AppImage` file. Make it runnable (`chmod +x`), then run it. |

GitHub wraps each artifact in its own zip file. Unzip the artifact first, then unzip or run what is inside it.

Artifacts are kept for 5 days. After that, a maintainer can build new ones by adding the label "build downloads" to the pull request into main.

Each artifact also has a small `smoke/*.json` report. It lists the checks the app passed on the build machine. It holds no personal data.

## Windows: "Windows protected your PC"

Windows shows a blue box titled **Windows protected your PC**, with the words **Unknown publisher**.

To run the app anyway, click **More info**, then **Run anyway**.

Why it appears: Windows checks the publisher's signature on programs downloaded from the internet. This app has no signature, because a signing certificate costs money and this project does not buy one. Windows therefore cannot say who made the file. The warning is about that missing signature. It does not mean that Windows has found a virus in the app.

Do not turn SmartScreen off to get past this. Only run the file if you downloaded it from the workflow run described above.

## Mac: "cannot be opened because Apple cannot check it"

macOS may say **"RetroMaxxed" can't be opened because Apple cannot check it for malicious software**, or that the app is from an unidentified developer.

Apple's steps for an app that is not signed by Apple (checked on Apple's support page "Open a Mac app from an unknown developer", on 29 December 2026):

1. Try to open the app once. Close the message.
2. Open **System Settings**, then **Privacy & Security** in the sidebar. Scroll down.
3. In the **Security** section, click **Open Anyway** next to the message about RetroMaxxed. The button stays available for about an hour after the first try. If it has gone, try to open the app again.
4. Enter your login password, then click **OK**. Next time, double-clicking the app opens it.

Only do this for an app you downloaded from the project's GitHub page. Do not turn off Gatekeeper or the security settings for every app. Apple advises against it.

On older macOS versions, right-click (or Control-click) the app and choose **Open**, then **Open** again.

Why it appears: Gatekeeper checks that apps are signed by a known developer and have been checked by Apple (notarized). This app is neither, because that costs money and this project does not pay for it. Gatekeeper cannot tell who made it. The message is about that. It does not mean the app is known to be harmful.

Moving the app to the Applications folder first is fine and does not change this.

The warning can also say the app is "damaged". That is usually the same unsigned download, not a broken file. If you are comfortable with Terminal and understand the trade-off, you can remove the download flag from the app with `xattr -dr com.apple.quarantine "/path/to/RetroMaxxed.app"`. That turns off the check Gatekeeper makes on files you downloaded, for that app only.

## Linux

The AppImage is built and started by the workflow on Ubuntu. Other Linux systems have not been tested. Make it executable first (right-click, Properties, Allow executing, or `chmod +x`).

If it does not start with a message about FUSE, install the FUSE 2 library your system provides (on Ubuntu, `libfuse2`).

## Writing a card asks for administrator rights

"Portable" here means that nothing is installed. It does not mean that writing a card needs no administrator rights. Writing a system to a memory card still asks for permission from your computer, and it only offers removable cards.

## Updates

The app can check GitHub for a newer version. When it starts it does this by itself. A ready update shows as a line beside **Settings** in the sidebar. You can switch the check off in **Settings**, under **Updates**. **Check for updates** always works. An installed Windows copy and an AppImage you can write to are updated by the app itself, when you press **Restart now** or close the app. Mac copies in an Applications folder that can be written are updated the same way: the app downloads the zip for your Mac's chip only after you press, checks its SHA-512 and size, and installs it on **Restart now** or when you close the app, but only while the app is free. The old copy stays hidden next to it until the new version starts; you can put it back by hand from there. A copy elsewhere (Downloads, a disk image, or a translocated path) shows a line that it isn't in your Applications folder yet, with **Move to Applications** and **Not now**. An Intel copy on an Apple chip is told that the Apple chip copy is faster, and can get it (same version) with one press. If macOS refuses the swap because App Management is off for RetroMaxxed, everything is put back and the line says which setting it is. Windows portable and zip copies, and an AppImage you can't write to, get a line and an **Open on GitHub** button. Nothing is downloaded or run without your press.

## Settings, backups and history

The only settings file is the update switch (`app-update.json` in the app's data folder). Backups go to `Documents/RetroMaxxed/Backups` on this computer (or `Documents/RK3326 Studio/Backups` when that folder was made before 1.0.0), unless you choose another folder in the Backup tab ("Where backups are kept"). Some sync folders (Dropbox, iCloud, Google Drive) are fine; a card or removable drive is refused. The change history for a card is kept on that card, in its `.rk3326-studio` folder. These downloads work the same way as an installed copy.
