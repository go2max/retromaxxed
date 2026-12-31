# Opening the shared library: the owner's steps

This is what you do, in order, to open the shared saves library. Nothing in this list is a key or a password. Never paste
a key into a chat, an issue, a file or a commit. Each step ends with how to see that it worked.

Before you start, run the rehearsal on your computer. It plays the whole path with made-up files and fake answers, and
needs no GitHub and no VirusTotal:

    node scripts/library-rehearsal.mjs

It should end with "21 of 21 steps as the rules say." and exit with no error.

1. **Create the public library repository.** On github.com, click **+** (top right), then **New repository**. Name it
   `retromaxxed-library`, choose **Public**, do not add a README, and click **Create repository**.
   *Works when:* the repository page opens and shows **Public** next to its name.

2. **Copy the library files in.** Copy everything inside the app's `library/` folder (not the folder itself) to the top of
   the new repository: `robot/`, `index.json`, `files/`, `state/`, `config.json` and the rest. Keep `files/.gitkeep`.
   Before you go on, open `library/robot/src/size-rules.json` and keep only sizes you have checked yourself.
   *Works when:* on the repository's front page you see `robot`, `index.json` and `config.json` at the top level.

3. **Copy the two form templates.** Make the folders `.github/workflows` and `.github/ISSUE_TEMPLATE`. Copy
   `library/workflows/share.yml` to `.github/workflows/share.yml`. Copy `library/issue-template/share.yml` and
   `library/issue-template/game.yml` to `.github/ISSUE_TEMPLATE/`.
   *Works when:* **Issues**, then **New issue** shows the two forms, "Share a save" and "Share my open-source game".

4. **Create the labels.** Click **Issues**, then **Labels**, then **New label**. Create `library-share`, `library-game` and
   `check-later`. The robot adds `check-later` itself; the forms add the other two.
   *Works when:* the Labels page lists all three.

5. **Create the private record repository.** Click **+**, then **New repository**. Name it `retromaxxed-library-records`, choose
   **Private**, do not add a README, and create it. Add no one else. This is where the short record of refused and stopped
   submissions is kept, for 12 months (see `library/POLICY.md`).
   *Works when:* the repository page shows **Private**, and only your account is listed under **Settings**, then **Collaborators**.

6. **Protect the main branch.** Open **Settings**, then **Rules**, then **Rulesets**, then **New branch ruleset**. Follow the
   list in `library/README.md` under "Protecting main" exactly: the three rules on, and in the bypass list only the
   **GitHub Actions** app. Set it to Active.
   *Works when:* the ruleset shows **Active**, and a direct push from your own computer to `main` is refused.

7. **Make a VirusTotal key, after reading the terms.** Read VirusTotal's terms for free keys first: 500 requests a day,
   not for a business, and files are passed on to its partners. Sign in to VirusTotal, open your account's API key page,
   and copy the key. Use it only for this project.
   *Works when:* you have the key copied, and you have not pasted it anywhere else.

8. **Save the key as a secret, and set the Actions permissions.** In the new repository open **Settings**, then **Secrets and
   variables**, then **Actions**, then **New repository secret**. Name it exactly `VIRUSTOTAL_API_KEY` and paste the key.
   Then open **Settings**, then **Actions**, then **General**, and under **Workflow permissions** leave the default, read.
   *Works when:* the secret is listed by its name with its value hidden, and the Actions page shows the **Library robot**
   workflow after you open an issue.

9. **Test it, then turn publishing on.** Keep `"publishing": false` in `config.json` until the rehearsal passes. Then set it to
   `true` and commit. Send one real save from the app with the **Share a save** form, and watch **Actions**, then **Library
   robot**. Its reply appears on the issue within half an hour, or at once with **Run workflow**.
   *Works when:* the issue is closed with the "published" reply, and `index.json` lists the save. A refused share gets the
   reason as its reply. To stop everything at any time, set `"publishing": false` again and commit.

10. **Set the address in the app and release it.** In the app's code, open `src/core/library-address.ts` and set
    `LIBRARY_REPO` to `'owner/retromaxxed-library'`, with your account in place of `owner`. Run the app's checks and build it.
    *Works when:* on the app's Library page, the "Shared saves library" list opens (it may be empty), and the Indie tester
    switch is no longer marked "Not open yet". Then release the app as usual.
