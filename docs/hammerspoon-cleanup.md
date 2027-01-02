# Clean up a Mac that had Hammerspoon

A Mac that ran the old plugins can still have links into a folder that is gone. Nothing here runs by itself. Do
the steps in this order, and stop when one does not go as it says.

1. **Back up.** Copy what the later steps touch, and keep links as links:

   ```sh
   backup="$HOME/natsume-cleanup-$(date +%Y%m%d-%H%M%S)"
   mkdir "$backup"
   [ -e "$HOME/.hammerspoon" ] || [ -L "$HOME/.hammerspoon" ] && cp -RP "$HOME/.hammerspoon" "$backup/dot-hammerspoon"
   [ -d "$HOME/Library/Application Support/natsume" ] && rsync -a --exclude '*.sock' "$HOME/Library/Application Support/natsume/" "$backup/natsume/"
   ```

2. **Quit Hammerspoon** if it runs, and turn off its "Launch Hammerspoon at login".

3. **Bring the checkout to `main`** and install from it, as the [README](../README.md) says. Do this on every Mac
   before the next step: the links are dangling only after the folder is gone.

4. **Move the dangling links away.** This lists the links in `~/.hammerspoon`, and `~/.hammerspoon` itself, whose
   target is missing:

   ```sh
   find -H "$HOME/.hammerspoon" -type l ! -exec test -e {} \; -print
   ```

   Move each one that pointed into the `hammerspoon` folder of this repository into `$backup`. Leave the other
   files and links: they are yours, or another program's.

5. **Move the hooks**, if this Mac still names the old ones: see "A Mac that has the old hooks" in
   [hooks.md](hooks.md).

6. **Leftovers in the checkout.** git leaves the files that it does not track, such as helpers that were built
   there. If a `hammerspoon` folder or an `engine` link is still at the root of the checkout, move it into
   `$backup`.

The files in `~/Library/Application Support/natsume/` can stay. The extension does not read `body-owner`,
`launcher-owner`, `hammerspoon-off`, or `hammerspoon-restore`. `release:switch` still reads `moved` when the
version that runs does not answer `moved-status`, to know what to compare after the next start.
