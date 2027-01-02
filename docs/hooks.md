# The hooks of zsh and Claude Code

`extension/hooks/` holds the two hooks that tell her when a command ended and when Claude waits.

| File | Who loads it | What it writes, in `~/Library/Caches/zhimo-natsume/` |
| --- | --- | --- |
| `zsh-hook.zsh` | One line of the zsh configuration loads it with `source`. | `cmd.log`, `fail.log` |
| `claude-hook.sh` | Three hooks in `~/.claude/settings.json` run it. | `claude.log` |

## A new Mac

```sh
python3 extension/hooks/install_hooks.py          # the three hooks of Claude Code
```

For zsh, add `source <this checkout>/extension/hooks/zsh-hook.zsh` to `~/.zshrc`.

## A Mac that has the old hooks

The old hooks are in the folder of the desktop watchers of the Hammerspoon plugins, in one of several checkouts.
That folder is gone from this repository, so a hook that still names it no longer works. Run this once, from the
checkout that the Mac is to use:

```sh
npx tsx scripts/migrate-hooks.ts --dry-run   # says what would change
npx tsx scripts/migrate-hooks.ts
```

It reads `~/.zshrc`, `~/.zshrc.local`, and `~/.claude/settings.json`, and changes only the paths of the two
hooks. It backs up each file that it changes, beside it, as `<name>.bak-<date>-<time>`. A link stays a link:
the file behind it is written. A second run changes nothing.

It knows these forms:

- `ZM_NATSUME_HOOK=<path>`, `source <path>`, `. <path>`, and `[[ -r <path> ]] && source <path>`
- `sh "<path>" start`, `wait`, or `done` on `UserPromptSubmit`, `Notification`, or `Stop`

Any other line or command about a hook stops it, and no file is written. It then says where the line is.

If the zsh configuration is a link into a repository of settings, the change is a local change there. Make the
same change in that repository, or the next update of it brings the old path back.
