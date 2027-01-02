# The sync of the shared settings

You change a setting, and a while later your other Macs have it too. The extension does this when the folder of
`settings.json` starts as a git checkout of the branch `prefs` with an upstream. The checkout is of your own private
repository. Its address is read from the checkout, and is not in this repository. The code is in `extension/sync/`.

The sync keeps its history in a bare repository of its own,
`~/Library/Application Support/natsume/sync-<id of the folder path>.git`. The folder of the settings is only a
folder of files to it: it never changes the HEAD, the index, or anything else of git there.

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

## Local changes and recovery

The main process watches the settings directory even with sync off or the panel closed. It checks the
directory identity on reads. If a watch fails, the directory disappears, or a snapshot cannot be read,
it retries after 1, 2, 4 and 8 seconds, then pauses. Recovery neither creates the directory nor writes
preferences. A fresh empty directory uses defaults. The legacy name is eligible until the primary file
is seen on the active path. If that file disappears or cannot be read, the panel keeps the last valid
settings and edits are refused. Save a valid empty JSON object under the primary name to reset defaults.
This history lives in memory only and starts over on a different path or a new process.

There is no idle poll. If the system silently drops a notification, the next panel refresh or settings
handoff reads the current file and applies changes. Reopening the panel or repeating the handoff can
restart a paused watch. Without a notification or another read, a silent change can remain undetected.

For an offline check, run `node_modules/.bin/vitest run extension/main/settings-watch.test.ts extension/main/settings.test.ts`.
The first suite controls watch failures and timing. The second uses real directory watches and temporary
files, including atomic replacement, deletion, recreation and a change of directory identity.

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
three under their old Chinese names. The extension reads, writes, and commits only these files.

**Other files in the folder are not updated any more.** A change of one on the branch stays on the branch, and a
change here stays here. To take one from the branch, fetch in the folder and restore only that file:

```sh
git -C "$HOME/.local/state/纸墨/偏好" fetch
git -C "$HOME/.local/state/纸墨/偏好" restore --source=origin/prefs -- <file>
```

The HEAD of the checkout stays where it was at the first run, so `git status` there shows the synced files as
changed. Do not discard these changes or check out another branch: the sync takes what it finds in the files as
your settings and gives it to your other Macs.

Her size, place, voice switch, and whether she is shown are kept on each Mac.
Keys of the keychain, the voiceprint, and the permissions of the system are not synced.

Sync skips a missing local file. If the remote removed a synced file since the common version, even as part of
a rename, sync stops before it writes anything. Check the intended names and reconcile the change manually. Sync
will neither delete the local copy nor recreate a retired file on the remote.

## The first run

The first run that reaches the remote takes three things from the checkout, and only reads it:

- the address of the upstream of `prefs` (and `user.name`, `user.email`, and `core.sshCommand` if the checkout has
  its own);
- the common version: where `prefs` of the checkout and of the remote part, so that a commit which never got out
  counts as an edit of this Mac and is committed once;
- the items that you have not chosen yet (`natsume-sync.json` in its git folder).

## Another address of the remote

The address is read from the checkout once. To change it later, set it in the repository of the extension:

```sh
git --git-dir="$(echo "$HOME/Library/Application Support/natsume/"sync-*.git)" remote set-url origin <address>
```

Put the `prefs` branch on the new address first. With more than one `sync-*.git` there, name the one to change.

## When

A minute after AIRI starts, a minute after the last change of a synced file, every 30 minutes, and on the button
"现在同步". One run at a time. git runs in child processes of the main process. It never asks for a password, and
each call has a time limit.

## One run

1. Fetch `prefs`.
2. Merge each file three ways, with the rules of `extension/sync/merge.ts`: the common version, the file here, and
   the fetched one. A removal of a synced file on the remote stops the run.
3. Where the result differs from the fetched one, commit it on top of the fetched commit, in an index of its own
   (`GIT_INDEX_FILE`, `git commit-tree`).
4. Push that commit to `prefs`. A refused push repeats the fetch and merge once. Nothing is forced.
5. Only then write the files and record the new common version. What you changed while the push ran is kept.

A run that is broken off anywhere is done again from the same common version. Without the network or a login
nothing is committed; your edits stay in the files and go out with a later run.

## The same item changed on two Macs

The branch keeps the value that was pushed first. This Mac keeps its own value in its file, and the window shows
both. Until you choose, each Mac uses its own, and the other items are synced as usual.

The row has the names and the wording of the settings window. An item without a name there is shown with its key.

- "保留这台的": the next run commits and pushes the value of this Mac.
- "用另一台的": the value of the other Mac is written here.
- If the value here changed since the row was shown, or a run got a newer value of the other Mac, both buttons
  leave the file alone and the row is refreshed. Edits to other items do not invalidate the choice.
- When the two values become equal, the question goes away.

The held items are in `natsume-sync.json` in the repository of the extension, beside the common version.

## Privacy

The log has the kind of a result and file names. It has no value, no address, and no path. The output of git is not
logged.
