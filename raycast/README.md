# raycast

The Raycast extension of Natsume. It asks Natsume, controls her, and runs shortcuts.

It takes the ⌘Space key, which the launcher of Hammerspoon had. On a Mac that still gives the key to Spotlight,
turn off "Show Spotlight search" in System Settings (Keyboard, then Keyboard Shortcuts, then Spotlight), and set
"Raycast Hotkey" to ⌘Space in the General settings of Raycast.

It is a separate Node package (`raycast/package.json`). The pure logic is in `src/lib`; it has no
Raycast and no React import, so the unit tests of the root project run it (`npm test` in the
repository root). The files `src/*.tsx` and the small command files only connect the logic to Raycast.
It shares the words of the `ask` command with the extension, in `extension/shared/ask.ts`, so the folder has to
stay inside this repository.

## Commands

| Command | What it does | Through |
| --- | --- | --- |
| Ask Natsume | Hands what you typed to the Natsume extension, which asks the official AIRI chat, and shows the answer. | `natsume.sock` |
| Show, hide, bigger, smaller, home, say, quiet, unquiet | Controls her on the desktop. | `natsume.sock` |
| Run shortcut | Lists the system shortcuts and runs one. | `/usr/bin/shortcuts` |
| Background progress | Lists the items of your Orca bots: waiting for you, in progress, waiting, done today. | `orca bot item` |
| Heading out | One page with all that waits for your decision, and what goes on without you. | `orca bot item` |

## Background progress and heading out

The bots are the ones of the setting "读谁的待办" of the extension (`bot@server`, or `bot` for this Mac). The
commands read it from the file of the extension (`desk.json` in the `natsume` folder of `Application Support`),
so they also work while AIRI does not run. They only read: `orca bot item list` and `orca bot item show`, with
each argument as one entry of a list and no shell, and 15 seconds for one call. A bot that cannot be read is
named with the reason (no `orca` command, not paired, no such bot, no connection, no answer in time, or an answer
that cannot be read), and then neither screen says that nothing waits for you. A day turns at 4 o'clock.

## Ask Natsume

The question goes into the current session of the official app, like a message typed in AIRI.
The answer shows in Raycast and also stays in the chat record of AIRI, once.

Raycast starts a new process for each command, so the Natsume extension, which runs as long as AIRI does, keeps
the questions in order and does the waiting. The command hands over what you pressed Return on, unchanged, and shows
what comes back. It has no token, no port, and no connection to the official channel.

- The input is the search bar of a list, and the one item sends on Return. (In a Raycast form the main key is
  Command and Return, not Return.) A second Return before the answer screen opens does not send a second question.
- One question is asked at a time. The others wait in the order in which they came, and the screen says so. At most
  8 wait; one more is turned away.
- A question can be at most one line of the control socket, 16 KB: about 5000 Chinese characters. A longer one
  stays in the search bar.
- Cancel, or close the screen, and the question is taken back. A question that is out already cannot be taken back
  from AIRI; its answer stays in the chat record.
- When AIRI does not run, the command opens it first. When she stopped by herself, the command starts her again.
- The extension waits at most 30 s for the channel and for the chat of the official app (a cold start), and 90 s
  for the answer. With no usable chat model or no selected chat, the question is not sent and the screen says why.
- A question that was sent and not refused is never sent again by itself. If the answer does not arrive, the screen
  offers a manual retry. For unsent questions, the edit action restores the exact input without sending it.
  Ordinary navigation clears the input.
- If text arrives without a matching end, the screen marks completion as unconfirmed. You can copy the received
  text or open AIRI to check the conversation.
- The Raycast extension and the Natsume extension come from one release. When they do not fit each other, the
  screen says which one to update.
- The command reads no clipboard, no selected text, and no window or app name (a test checks the source).

How the extension talks to the channel is in `docs/main-layer.md` ("The control socket", "The official channel").

## Control

`show`, `hide`, `home`, `size`, `say`, and `quiet` go to `~/Library/Application Support/natsume/natsume.sock`.
"Open AIRI" on a failed question opens the app and then sends `open-chat`, which brings the chat window to the front.
`show`, `open-settings`, a question, and "Open AIRI" open AIRI by its bundle id when it does not run, wait at most
20 seconds, and then send one time. When she is not running all the same, the command says so. "Bigger" and "smaller" move one step in the list
0.6, 0.8, 1, 1.25, 1.5, 2. The extension is asked for her size first (`size-state`), so a scroll or another
display counts. The answer also says the largest size that her display has room for: a step above it is that
size, and at it nothing is sent. An extension that does not know the question leaves the last size that was sent from here.
`home` does not change the size.

When the extension stopped by itself, `natsume.sock` is gone. `show` then goes to `natsume-wake.sock` in the
same folder, which takes only `show` and starts her again.

## Run shortcut

`/usr/bin/shortcuts list` gives the names; `/usr/bin/shortcuts run <name>` runs one. The name is one argument of
the process and never goes through a shell. Nothing is given to the shortcut as input.

## Develop

```sh
cd raycast
npm ci
npm run dev        # Raycast loads the extension from this folder
npm run typecheck
```

No author name or contact is in `package.json`: the `author` field is a placeholder, and Raycast says that it is not
a known user (`ray lint` fails on it; there is no lint script). Replace it if the extension is ever published.

CI uses the separate lockfile in this directory. When updating dependencies, run `npm install` here and
commit `package-lock.json` alongside `package.json`. Review any publishing scan matches against the public
npm package names in the lockfile.
