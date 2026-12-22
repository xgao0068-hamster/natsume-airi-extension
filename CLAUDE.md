# Rules for this repository

This repository is public. Every push can be read by anyone, and you cannot take it back.
Read [docs/public-repo-rules.md](docs/public-repo-rules.md) before you push or open a PR.

- Work on a branch and open each PR with `--base dev`. `main` is the release line.
- Before you run `gh` or `gh-as`, add `--repo <owner>/natsume-airi-extension`. Without it, the command can go to a different repository.
- Before you commit, make sure that `git config user.email` is a GitHub noreply address.
- Before you push, run `scripts/scan-secrets.sh --base origin/dev` and `scripts/check-names.sh --base origin/dev`.
- Never push to `moeru-ai/airi`, and never open a PR or an issue there.
- Put file names, directory names, and code in English. Text that users see is in Chinese.
- Do not commit the Live2D Cubism Core.
- The extension never sends window titles, clipboard text, or app names to a model.
