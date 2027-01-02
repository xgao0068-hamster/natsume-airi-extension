# raycast

The Raycast extension of Natsume. It asks Natsume, controls her, and runs shortcuts.

It takes the ⌘Space key, which the launcher of Hammerspoon had. On a Mac that still gives the key to Spotlight,
turn off "Show Spotlight search" in System Settings (Keyboard, then Keyboard Shortcuts, then Spotlight), and set
"Raycast Hotkey" to ⌘Space in the General settings of Raycast.

It is a separate Node package (`raycast/package.json`). The pure logic is in `src/lib`; it has no
Raycast and no React import, so the unit tests of the root project run it (`npm test` in the
repository root). The files `src/*.tsx` and the small command files only connect the logic to Raycast.
The reading of a reply with a wrong mark is shared with the extension, in `extension/shared/reply-marks.ts`,
so the folder has to stay inside this repository.

## Commands

| Command | What it does | Through |
| --- | --- | --- |
| Ask Natsume | Sends what you typed to the official AIRI chat and shows the answer. | The official channel (`ws://127.0.0.1`) |
| Show, hide, bigger, smaller, home, say, quiet, unquiet | Controls her on the desktop. | `natsume.sock` |
| Run shortcut | Lists the system shortcuts and runs one. | `/usr/bin/shortcuts` |

## Ask Natsume

The question goes into the current session of the official app, like a message typed in AIRI.
The answer shows in Raycast and also stays in the chat record of AIRI, once.

- The input is the search bar of a list, and the one item sends on Return. (In a Raycast form the main key is
  Command and Return, not Return.) A second Return before the answer screen opens does not send a second question.
- Leave the token of the preferences (a password field) empty. The command then reads the token from
  `server-channel-config.json` in the user data folder of the official app.
  A token that is filled in the preferences is used instead, and the file is not read. Use this for an
  AIRI that runs with another profile. The port comes from the preferences in both cases.
  The token is not logged, not shown, and not in an error text.
- The only host is `127.0.0.1`. When the command reads the config, one with TLS, or with a host that is not
  a loopback address, is refused.
- The timeouts: connect 3 s (two more tries after 0.5 s and 1.5 s), login 5 s, answer 90 s.
- A cold start: the official server gives `input:text` to one registered chat consumer of the group `chat-ingestion`, and
  it drops the event without a word when there is none. So the question asks for a `required` delivery. When AIRI is
  open but no consumer is registered yet, the server refuses it at once. The command then waits one second and sends
  again, for at most 30 s. A refused question did not reach anyone, so this does not send it twice.
- The channel says nothing when the chat cannot answer (no usable chat model, no selected chat) or when the turn
  fails. So the command asks the extension (`airi-state` on `natsume.sock`):
  - Before it sends: with `no-model` or `no-session`, asked twice 2 s apart, the question is not sent. The screen says why.
  - While no answer is here, every 3 s: the command says that AIRI failed when the chat is not `answering` for 6 s
    after it was, or for 30 s when no `answering` was seen (or when another turn ran before the question was sent).
    A failure that is over within one poll, such as a rejected key, is in the second case.
  - With `unknown`, without the extension, or with an older one, the command waits 90 s as before.
- A question that was sent and not refused is never sent again by the command. If the answer does not
  arrive in 90 s or the connection breaks before any text arrives, the screen offers a manual retry.
  For unsent questions, the edit action restores the exact input without sending it. Ordinary navigation clears the input.
  Oversized questions stay in the search bar for editing.
- The answer is the `output:gen-ai:chat:message` events of the turn, and `output:gen-ai:chat:complete` ends it. The stage puts the
  input that it answered in every answer of a turn that came from the channel. The command takes an answer only when
  the parent id matches its event or, without a parent id, the input echoes its question.
  If text arrives without a matching end event, the screen marks completion as unconfirmed.
  You can copy the received text or open AIRI to check the conversation.
- One question at a time holds the channel, from connection setup through the answer. Other commands poll every
  250 ms for up to 90 s. A live turn never expires by age.
  The command publishes a private, nonempty `ask.lock` directory. Its empty marker carries a process ID, a random
  turn ID and a file descriptor. The command keeps the file open until release. When Node terminates a worker,
  it closes that worker's handles even if the host stays alive. Only a command in the same process can check
  whether the descriptor is closed or now points to a different file. Other processes wait for release or host exit.
- What goes up is fixed: the login, the heartbeat, and `input:text` with the one field `text`.
  The command reads no clipboard, no selected text, and no window or app name (a test checks the source).
  It does not announce itself as a module: the server sends the chat output to every logged in peer.

### If the queue stays busy

A live process with an older marker, an incomplete legacy file or an inconclusive check can keep a command
waiting. Let active questions finish. If necessary, quit Raycast completely and restart it to let the next
command recover a dead process's lock. If the problem persists, quit Raycast again and verify that no command
or extension host is running before moving only `ask.lock` in this extension's support folder aside for inspection.
If you cannot verify that, leave it alone. Never remove a lock based on its age.

## Control

`show`, `hide`, `home`, `size`, `say`, and `quiet` go to `~/Library/Application Support/natsume/natsume.sock`.
"Open AIRI" on a failed question opens the app and then sends `open-chat`, which brings the chat window to the front.
`show`, `open-settings`, a question, and "Open AIRI" open AIRI by its bundle id when it does not run, wait at most
20 seconds, and then send one time. When she is not running all the same, the command says so. "Bigger" and "smaller" move one step in the list
0.6, 0.8, 1, 1.25, 1.5, 2. The socket has no query for the size, so the extension remembers the last
size it sent; `home` does not change the size.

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
