# Maintainer notes

[`main-branch-ruleset.json`](main-branch-ruleset.json) is the protection rule for `main`. With it switched on:

- Nobody can push to `main`, delete it or rewrite its history.
- Every change needs a pull request approved by the maintainer.
- Only repository admins can merge.

GitHub enforces rules like this on public repositories, or on private ones with a paid plan.

- [Work log](work-log/README.md): one note per merged change, and [troubleshooting](troubleshooting.md) by symptom.
