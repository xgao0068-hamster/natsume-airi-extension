# The connection to the helper of reminders and calendar

The helper is `natsume-events.app` ("夏目提醒（AIRI）"), built from `extension/watch/reminders.swift`.
The TypeScript side is `extension/watch/agenda.ts`.

## Start

1. The extension listens on a Unix socket `ev-<8 hex digits>.sock` in
   `~/Library/Application Support/natsume/` and sets its mode to `600`.
2. It starts the helper: `open -g -n -a natsume-events.app --args --connect <socket> --token <32 hex digits>`.
3. The helper connects and sends `hello` with the token. The extension drops a connection that sends
   anything else first. After a good `hello` it stops listening, so the socket file is gone and nobody
   else can connect.

The helper exits when the connection ends. The extension waits 15 seconds for the `hello`.

## Messages

One JSON object per line, UTF-8.

From the helper:

- `{"type":"hello","token":"…"}`
- `{"type":"snapshot","access":{"events":"full","reminders":"full"},"events":[…],"reminders":[…]}`
  - `access` is `full`, `write`, `denied`, `restricted`, `undetermined`, or `unknown`.
  - `events`: every event of today and tomorrow, also the ended ones. Absent unless access is `full`.
  - `reminders`: the open reminders that are due today or earlier, or have no time. Absent unless access
    is `full`, and absent when the fetch failed.
  - An event has `id`, `title`, `cal`, `start`, `end`, `allDay`, and may have `loc`, `link`, `linkKind`.
    A reminder has `id`, `title`, `list`, and may have `due`, `allDay`, `overdue`. Times are seconds.
- `{"type":"reply","id":1,"ok":true,…}` or `{"type":"reply","id":1,"ok":false,"error":"…","detail":"…"}`

From the extension:

- `{"id":1,"args":["complete","--id","…","--due","…"]}`. The commands are `today`, `add`, `addEvent`,
  `auth`, `complete`, and `refresh`. The head of `reminders.swift` lists their arguments.

A snapshot is sent after `hello`, after `EKEventStoreChanged`, at the change of the day, after a wake,
when the permission changed (looked at every 2 seconds, because the system sends no notification),
and after `add`, `addEvent`, `complete`, `refresh`, and `auth --request`. A failed fetch of the
reminders is tried again after 1 minute.

## Who connects

- The watch process keeps one connection. When it ends, what was known is forgotten and a new helper is
  started after 1 second. If the helper before that one also ended within 60 seconds, the start waits
  5 minutes. `listen.calendar` (a voice command added to the calendar, or was refused) sends `refresh`.
- The listen process makes its own connection for each voice command and closes it after the reply, so
  that helper is a second, short-lived one.

No title, place, or link goes to a log.
