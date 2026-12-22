# hammerspoon

The Hammerspoon part of Natsume. It is the slim copy of the plugins that stay, with one change:
the `natsume` plugin can give the body to the AIRI extension.

The body is the Live2D window of Natsume, her physics, and her place on the desktop. It has one owner at a time.
The owner is a file with one word. There is always exactly one Natsume on the desktop.

## Who is the body

The file is `~/Library/Application Support/natsume/body-owner`. It holds one word.

| Content of the file | Hammerspoon | The extension |
| --- | --- | --- |
| `extension` | Starts no renderer and opens no window. The `natsume` service is a thin shell (`plugins/natsume/thin-shell.lua`) that passes `say`, `react`, `show`, `hide`, `size`, `home`, and `quiet` to `natsume.sock`. | Opens its window. |
| `hammerspoon`, no file, or anything else | The body works as it did before (`plugins/natsume/natsume.lua`). | Opens no window and writes one log line. |

Both sides read the file when they start. Only the exact word `extension` (with spaces and line ends around it) counts.
A file that is empty, longer than 64 characters, unreadable, or has another word means `hammerspoon` here
and "no window" there, so no content of the file gives two bodies. `test/fixtures/body-owner-cases.json` is the
table of cases. The Lua spec and `extension/main/hammerspoon-contract.test.ts` both run it.

## Switch to the extension

1. Write the word: `printf 'extension\n' > ~/Library/Application\ Support/natsume/body-owner`
   (make the `natsume` folder first if it is not there).
2. Reload Hammerspoon. Natsume disappears from the desktop.
3. Start the official AIRI app, or restart it if it runs. The extension opens its window.

## Switch back

1. Quit the official AIRI app. The extension reads the file only when it starts, so its window closes with the app.
2. Write the word `hammerspoon`, or delete the file: `printf 'hammerspoon\n' > ~/Library/Application\ Support/natsume/body-owner`
3. Reload Hammerspoon. The Hammerspoon body comes back.

The two switches are one file and one reload. The order matters only so that the two bodies are never on
the desktop together.

The body of the Hammerspoon mode needs the renderer and the shell configuration of the old checkout.
They are not in this repository. Link them once into the root of this checkout:

```sh
ln -s <the old checkout>/integrations/natsume-hammerspoon/engine engine
```

The link is ignored by git. Without it the `hammerspoon` mode cannot start the renderer, and the log says so.
The `extension` mode does not need it.

## What the thin shell does

- `say` and `react` come from the desktop watchers, the reminders, the voice commands, and the receipts
  of the launcher (`launcher.done`, `launcher.fail`). The shell sends them as `say` (a bubble) and `react` (an expression).
- `say` only shows the text. It does not go to a model. The shell never adds a window title, the text of the clipboard,
  or the name of an app: it passes on the line that a watcher already made for the bubble.
- The extension is not running (no socket file), or it does not answer: the command is dropped quietly.
  Each command uses its own short connection with a timeout, and at most 8 are open at once, so nothing waits
  and nothing piles up.
- The old questions ("is she lifted", "is she sitting") get the answer "no". The watchers then say their lines as usual.
- The log has the type of a command and the reason of a drop, never the text.

## What stays and what is gone

Stays: `core`, `launcher` and the `launcher-*` plugins, `menuclock`, `natsume-desktop` (the desktop watchers and
their lines), `natsume-reminders`, `natsume-listen` (the command branch; there is no chat plugin, so the chat branch
is off), `natsume-settings` (the panel), and `natsume` (the shell and the old body).

Gone, because the official AIRI takes over: `natsume-roam`, `natsume-airi`, `natsume-ask`, `natsume-chat`.
The update script of the settings panel is not copied. It assumes the layout of the old checkout.

## Known gaps

- The size slider and the update button of the settings panel still point at the old body and the old checkout.
  The panel reads `zhimo.natsume.scale`. The shell keeps the size of the extension in its own key
  (`zhimo.natsume.extensionScale`), because the unit is not the same. Pointing the panel at the extension is a later change.
- The option cards that the desktop watchers show next to her need her window frame. The shell has none, so those cards do not show.
  The lines and the bubbles are not affected.
- The watchers that make her climb a window or sit on one do nothing in the `extension` mode: the extension does the physics.
- The settings catalog and a few copied specs still mention the plugins that are gone and `update.sh`.
  `plugins/natsume-settings/panel_spec.lua`, `plugins/natsume/voice_spec.lua`, and `test/paths_spec.lua` are the ones known to need an update.
- The shell sends the hidden state and the size to the extension once, when it starts. A command that finds the
  extension not running is dropped, and nothing is sent again later.

## Install

`init.lua`, `core`, `plugins`, and `plugins.json` of this directory are linked into `~/.hammerspoon/`.
`design/` at the root of the repository holds the style sheet that some plugins read.

## Tests

`test/run.sh` runs every `*_spec.lua`, `*_spec.js`, and `*_spec.py` under this directory. It needs Lua 5.4 and Node.js.
`test/run.sh body-owner_spec natsume/control_spec thin-shell_spec` runs the specs of the adapter only.
The specs that need a Mac session, an installed asset pack, or the built renderer are not copied.
The other specs of the old plugins come with their code. They have not been run in this repository yet,
and the CI job runs only the specs of the adapter. Wiring in the rest is a later change.
