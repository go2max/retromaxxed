# Contributing

Thanks for helping. This page covers how to get a change into the project.

## The short version

- Work on **your own branch**, never on `main`.
- Open a **pull request** (a request to add your change) into `main`.
- A maintainer reviews it and **does the merging**. Please don't merge your own, even if GitHub shows the button.

## Ways to help without code

- **Test** something on your handheld and write down what happened.
- **Report your device** with the [device report form](https://github.com/go2max/rk3326-studio/issues/new?template=device-report.yml).
- **Write or improve a guide.** Clear, plain English is very welcome.
- **Add a photo** to the [photobook](docs/photobook.md).

## Making a change

### 1. Pick an issue

Browse the [open issues](https://github.com/go2max/rk3326-studio/issues) and comment on the one you want. Each explains what to build and how to tell when it's done. Check "Depends on" first, because some can't be finished until another is.

Have a new idea? Open a feature request before doing a lot of work, so we can agree on it.

### 2. Get your own copy

Press **Fork** at the top of the GitHub page, then:

```bash
git clone https://github.com/YOUR-USERNAME/rk3326-studio.git
```

```bash
cd rk3326-studio
```

If you've been given direct access to this repository, you can skip the fork and clone it directly. The branch rule still applies.

### 3. Create a branch

Name it after the issue number and what you're doing:

```bash
git checkout -b 50-mac-file-cleaner
```

### 4. Make the change and commit it

Keep each pull request to one issue. Small ones get reviewed faster.

```bash
git add .
```

```bash
git commit -m "Add Mac leftover file cleaner"
```

Commit messages are one plain sentence in the imperative, such as the examples in the project's history:

- `Add Mac leftover file cleaner`
- `Remove numbers from titles (#44)`

Put the issue number at the end when it helps, and add a `Refs #50` line in the body if the commit is part of an issue. Describe what the change does, not how you got there.

### 5. Push and open a pull request

```bash
git push -u origin 50-mac-file-cleaner
```

GitHub will show a button to open a pull request. Start the title with the kind of change, like `fix(saves): keep the list after a refresh` or `feat(games): add a filter`. A check tells you if it's off. Choose `main` as the target and fill in the form. Write `Closes #50` in the description if it completes the issue, or `Refs #50` if it only covers part of it.

### 6. Review

A maintainer will read it and may ask for changes. Push more commits to the same branch and the pull request updates itself. When it's ready, a maintainer merges it.

If you've heard nothing after a week, leave a polite comment.

## Safety rules

This app will work on people's SD cards and saves. Changes that break these rules won't be merged:

1. Never write to the computer's own drives ([#13](https://github.com/go2max/rk3326-studio/issues/13)).
2. Show what will change before changing it ([#84](https://github.com/go2max/rk3326-studio/issues/84)), and make it undoable where possible ([#85](https://github.com/go2max/rk3326-studio/issues/85)).
3. If the app can't identify something, it says so. It never guesses.
4. Test anything that writes to a card on a spare card, and say which handheld and system you used.
5. Never include games, BIOS files, passwords or personal information, in code, screenshots or issues.
6. Only include other people's files if their licence allows it, and credit them. The [content policy](docs/content-policy.md) says what is not allowed, and [CREDITS.md](CREDITS.md) lists the work we credit.
7. Every new tool that changes files arrives with tests in `test/`, and the tests run with `npm test` on a computer with no card. Tests change files only in folders made under the system's temporary folder (`test/temp-folders.test.ts` checks this).

## Using AI tools

That's fine. You're still responsible for the result: read it, test it, and be ready to explain it.

## License

The project uses the [GPL-3.0 license](LICENSE). By opening a pull request, you agree that your contribution can be shared under it. Before you add a library, data file or program, add it to [CREDITS.md](CREDITS.md) with its licence and address.

## Code setup

You need [Node.js](https://nodejs.org) 22.12 or newer. Check with:

```bash
node --version
```

In the project folder, install what the app uses:

```bash
npm install
```

Start the app. It updates as you edit:

```bash
npm run dev
```

Before opening a pull request, run every check. GitHub runs the same ones on Windows, macOS and Linux:

```bash
npm run check
```

If you changed how the app looks, retake the screenshots:

```bash
npm run screenshots
```

The app is built with Electron, React and TypeScript. [This page](docs/decisions/001-electron.md) explains why.

For a tour of the code and the rules for touching a card, read the [code map](docs/code-map.md). The [worked examples](docs/worked-examples.md) show a real console entry, a screen entry, and how to make a pretend card for a test. To run only one test file while you work:

```bash
npx vitest run test/<file>.test.ts
```

**An easy first change:** add a missing console to [`data/consoles.json`](data/consoles.json). Each entry has the folder name, the name people know it by, and its game file types.

**Adding a screen:** screens are listed in [`data/screens.json`](data/screens.json) by a fingerprint of their start-up commands. If the app says "Not recognised", its card report shows the first part of that fingerprint. Send it with a [device report](https://github.com/go2max/rk3326-studio/issues/new?template=device-report.yml).

**Adding a log fix:** the problems the app can explain are listed in [`data/log-rules.json`](data/log-rules.json). See [the short guide](docs/adding-log-rules.md).

## Be kind

Everyone here was new once. Please read the [code of conduct](CODE_OF_CONDUCT.md).
