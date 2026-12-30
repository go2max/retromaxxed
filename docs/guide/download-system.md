# Download a system in the app

When you move to a new system, the app can download its image file for you. It looks up the newest release of the project on GitHub, downloads the file, and checks it. It does not write anything to a card. Writing comes later, as its own step.

## Steps

1. Open the **Move to a new system** page, and go to step 2, **Choose a system**. Pick the system.
2. Go to step 3, **Download it**. The page says **Download it here**.
3. Press **Look for the newest version**. The app lists the image files in the release.
4. Press the file's name in the list. The app shows its size and whether there is room for it.
5. Read the checksum line. See the words below.
6. Press **Start the download**. Press **Back to the list** to choose another file.
7. Wait for the progress line. Press **Pause** to stop for now, or **Stop** to end.
8. When it is done, the app checks the file and goes on to the next step.

If you stop or close the app part way, press **Continue** when the page offers it. The part already downloaded is kept.

## What the checksum line means

A checksum is a short code that proves a file is exactly the one the project published.

- If the release gives a SHA-256 for this file, the app checks the download against it.
- If the release has a checksum file that names this file, the app checks the download against that.
- If no checksum was published for the file, nothing can be checked against one. You can still go on, but the file is not proven.

## If something is wrong

- If the app says it could not reach GitHub, check your connection, or download the file yourself with the browser button on the page.
- If a newer version is out, the page says so. Nothing is installed by itself. Choose the newer file from the list if you want it.
- If the page says the file does not match, the file is damaged, or it changed after it was published. Do not use it. Download it again.
- If the release has no image files, use the browser button, and read the project's page.

## Not tried yet

The download and the check have been tested with made-up releases. Check the file yourself against the project's page before you write it to a card.

*Checked against the app's code on 2026-12-30. Not tried on a real handheld yet.*
