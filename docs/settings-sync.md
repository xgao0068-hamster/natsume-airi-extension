# The sync of the shared settings

You change a setting, and a while later your other Macs have it too. The extension does this when the folder of
`settings.json` is a git checkout of the branch `prefs` with an upstream. The checkout is of your own private
repository. Its address is read from the checkout, and is not in this repository. The code is in `extension/sync/`.

## Setting up a new Mac

The folder is `~/.local/state/纸墨/偏好`. git must already be able to sign in to your repository without asking.

```sh
mkdir -p "$HOME/.local/state/纸墨" "$HOME/Library/Application Support/natsume"
git clone --branch prefs --single-branch <address of your private repository> "$HOME/.local/state/纸墨/偏好"
echo settings >> "$HOME/Library/Application Support/natsume/moved"
```

Then restart AIRI. The extension does not clone by itself. The third line is for a Mac without Hammerspoon; add
the other items of `MOVED_ITEMS` (`extension/main/moved.ts`) to the same file, one on each line. Where nobody has
said another place for `settings.json`, the one of this folder is used.

For listening, paths supplied by Hammerspoon (including those saved in `listen-files.json`) take priority.
Without them, the extension looks beside the active settings file for `voice-vocabulary.json`, then its old
name `语音词表.json`. It uses `private-vocab.json` from the same folder if present. Only regular files qualify.
The extension neither creates word lists nor saves these inferred paths. The log entry `listen-files-missing`
lists missing names. Listening requires the main list and can work without the private one.

## Switching it off

With the environment variable `NATSUME_NO_SETTINGS_SYNC` set to any value in the environment of AIRI, nothing is
synced and the extension does not run git. Use it on a Mac where you try a build, so that what you change there does
not reach your other Macs.

```sh
launchctl setenv NATSUME_NO_SETTINGS_SYNC 1    # then quit AIRI and open it again
launchctl unsetenv NATSUME_NO_SETTINGS_SYNC    # to switch it on again, after the next start of AIRI
```

A restart of the Mac forgets the variable. Check that it took effect before you change anything: the group "同步" of
the settings window names the variable, and the log has `settings-sync state=off why=switch`.

The switch stops git only. The settings are still written to `settings.json`, so a change that you make in a real
checkout while it is set is synced by the next start without it. To try things that must never leave this Mac, point
the extension at a checkout of a test repository, or put the files back before you switch it on again.

## What is synced

`settings.json`, `voice-vocabulary.json`, `context-menu.json`, and `private-vocab.json`, and the copies of the first
three under their old Chinese names. Only these are committed. Other files of the branch are pulled, and the
extension does not change them. Her size, place, voice switch, and whether she is shown are kept on each Mac.
Keys of the keychain, the voiceprint, and the permissions of the system are not synced.

A file that is removed on one Mac is not removed on the others.

## When

A minute after AIRI starts, a minute after the last change of a synced file, every 30 minutes, and on the button
"现在同步". One run at a time. git runs in child processes of the main process. It never asks for a password, and
each call has a time limit.

## One run

1. Look at the checkout. During a merge, a rebase, another operation of git, or with `index.lock`, it stops.
2. Commit the synced files that changed.
3. Fetch `prefs`.
4. Merge item by item, with the rules of `hammerspoon/plugins/natsume-settings/merge_settings.py`. The merge commit
   is made in an index of its own, so the checkout is never in a merge. A file that is not synced and was changed on
   both sides is merged by lines; where that fails, the run stops.
5. Bring the folder up to date. git refuses this when another file has a change here that would be lost.
6. Push `prefs` only. A refused push is fetched and merged once more. Nothing is forced, reset, or stashed.

Without the network or a login, the commit stays and the next run does the rest. The window shows when it last
worked.

## The same item changed on two Macs

The branch keeps the value that was pushed first. This Mac keeps its own value in its file, not committed, and the
window shows both. Until you choose, each Mac uses its own, and the other items are synced as usual.

The row has the names and the wording of the settings window. An item without a name there is shown with its key.

- "保留这台的": the next run commits and pushes the value of this Mac.
- "用另一台的": the value of the other Mac is written here.
- When the two values become equal, the question goes away.

The held items are in `natsume-sync.json` in the git folder of the checkout. That file is never committed. While an
item is held, `git status` in the checkout shows the file as changed. That is expected.

## Privacy

The log has the kind of a result and file names. It has no value, no address, and no path. The output of git is not
logged.
