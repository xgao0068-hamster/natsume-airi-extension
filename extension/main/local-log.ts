import type { FileHandle } from 'node:fs/promises'
import type { Logger } from './ports'

import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'

import { AIRI_CHECKS } from './airi-check'
import { errorCode } from './ports'

const segments = ['Library', 'Logs', 'zhimo-natsume']
export const logsDirectory = (home: string) => join(home, ...segments)

const HEADER = Buffer.from('# natsume extension events v1\n')
const FILE_BYTES = 5_000_000
const QUEUE_SIZE = 64
const WINDOW_MS = 30_000
const FLAGS = constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDWR | constants.O_APPEND

/** Refuse old files, links, devices and files that someone else can read. */
async function ownedFile(path: string): Promise<FileHandle | undefined> {
  const info = await lstat(path).catch((error) => {
    if (errorCode(error) !== 'ENOENT')
      throw error
  })
  if (!info)
    return
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o600)
    throw new Error('Unsafe log file')
  const file = await open(path, FLAGS)
  try {
    const current = await file.stat()
    const prefix = Buffer.alloc(HEADER.length)
    if (current.ino !== info.ino || current.dev !== info.dev || current.nlink !== 1
      || (await file.read(prefix, 0, prefix.length, 0)).bytesRead !== prefix.length || !prefix.equals(HEADER))
      throw new Error('Unrecognized log file')
    return file
  }
  catch (error) {
    await file.close()
    throw error
  }
}

async function append(home: string, batch: string): Promise<void> {
  if (!(await lstat(home)).isDirectory())
    return
  let dir = home
  for (const segment of segments) {
    dir = join(dir, segment)
    await mkdir(dir, { mode: 0o700 }).catch((error) => {
      if (errorCode(error) !== 'EEXIST')
        throw error
    })
    if (!(await lstat(dir)).isDirectory())
      return
  }
  const path = join(dir, 'extension.log')
  const archive = join(dir, 'extension.previous.log')
  const file = await ownedFile(path)
  if (file) {
    try {
      if ((await file.stat()).size + Buffer.byteLength(batch) <= FILE_BYTES) {
        await file.appendFile(batch)
        return
      }
    }
    finally {
      await file.close()
    }
    await (await ownedFile(archive))?.close()
    await rename(path, archive)
  }
  // A failed first write must never leave a partial header under the live name.
  // link publishes the complete inode only if the destination is still absent.
  const temporary = join(dir, `.extension-${randomUUID()}.tmp`)
  const fresh = await open(temporary, FLAGS | constants.O_CREAT | constants.O_EXCL, 0o600)
  try {
    try {
      await fresh.writeFile(HEADER.toString() + batch)
    }
    finally {
      await fresh.close()
    }
    await link(temporary, path)
  }
  finally {
    await unlink(temporary)
  }
}

const events = new Map<string, string>()
function allow(source: string, names: string): void {
  for (const name of names.split(' '))
    events.set(name, source)
}
allow('main', 'extension-start extension-stop extension-revived extension-disabled setup-failed start-failed window-failed standby-failed placement-save-failed control-socket-failed control-socket-in-use channel-disconnected channel-ready channel-send-failed callback-error airi-check')
allow('settings', 'settings-start-failed settings-page-failed settings-failed settings-sync-failed settings-sync')
allow('stage', 'stage-assets-missing stage-window-closed stage-fault stage-not-ready renderer-gone stage-failed')
allow('body', 'body-script-missing body-fault body-heartbeat-missed body-stable')
allow('desk', 'desk-beat-state desk-start-failed')
allow('voice', 'voice-assets-missing voice-start-failed voice-settings-not-written chat-reading')
allow('listen', 'listen-start-failed listen-state listen-files-not-written listen-taken listen-handed-back')
for (const source of ['body', 'desk', 'listen', 'voice']) {
  for (const suffix of ['restarting', 'disabled', 'spawn-failed', 'send-failed', 'message-rejected'])
    events.set(`${source}-${suffix}`, source)
}

// Child event names are checked before any splitting. They cannot impersonate a supervisor.
const childEvents = new Map<string, string>()
for (const name of ['watcher-failed', 'state-not-written', 'copy-failed'])
  childEvents.set(`desk-${name}`, 'desk')
for (const name of ['listen.start', 'listen.stop', 'helper.retry', 'listen.state.failed', 'mic.exit', 'mic.fail', 'mic.error', 'wake.error', 'wake.fail', 'recognize.failed', 'model.failed', 'live.failed', 'whisper.failed', 'soniox.failed', 'reminder.build-failed', 'reminder.launch-failed'])
  childEvents.set(`listen-${name}`, 'listen')
// The only child events that keep something of their line: which application used the microphone, as a
// fixed category or as an identifier. The whole line has to match, so no other text comes along.
const childLines = new Map([
  ['desk-mic-app', /^\[natsume\] desk-mic-app (why=(?:zoom|teams|facetime|tencent-meeting|feishu|webex|browser|wechat))$/],
  ['desk-mic-unknown', /^\[natsume\] desk-mic-unknown (why=[\w.-]{1,64})$/],
])
for (const name of childLines.keys())
  childEvents.set(name, 'desk')

// Opposite transitions share a key so recovery immediately re-arms the old state.
const transitions = new Map([
  ['channel-ready', 'channel'], ['channel-disconnected', 'channel'],
  ['body-restarting', 'body'], ['body-stable', 'body'], ['body-disabled', 'body'],
  ['listen-taken', 'ownership'], ['listen-handed-back', 'ownership'],
  ['listen-listen.start', 'listening'], ['listen-listen.stop', 'listening'],
  ['extension-start', 'extension'], ['extension-stop', 'extension'],
  ['extension-disabled', 'extension'], ['extension-revived', 'extension'],
])

const syncReasons = new Set('merging rebasing busy unknown-state broken-file broken-remote not-a-file outside-settings remote-removal staged local-changes unrelated state-file identity git network login timeout rejected no-remote-branch'.split(' '))
const faults = new Set('page-error page-rejection pose-preload-failed preload-failed warm-up-failed anchors-failed pose-failed turn-failed sheen-failed textures-unread texture-decode-failed gesture-failed drawn-face-failed hair-paint-failed hair-paint-unread hair-paint-unfit refine-failed air-failed cubism-core-missing stage-start-failed webgl-context-lost'.split(' '))

/** Every line that the self-check of the official app can write. */
const airiChecks = new Set(AIRI_CHECKS.flatMap(item => [`item=${item.id} state=mismatch affects=${item.affects}`, `item=${item.id} state=ok`]))

/** Reconstruct a record from constants and bounded numbers. Never copy a console line. */
function record(line: string, childEvent?: string): { key: string, text: string } | undefined {
  if (childEvent !== undefined) {
    const source = childEvents.get(childEvent)
    if (!source)
      return
    const text = `[${source}] ${childEvent}`
    const pattern = childLines.get(childEvent)
    if (!pattern)
      return { key: childEvent, text }
    const field = pattern.exec(line)?.[1]
    return field ? { key: childEvent, text: `${text} ${field}` } : undefined
  }
  if (line.length > 1024 || /[\r\n\u2028\u2029]/.test(line))
    return
  const [tag, event, ...fields] = line.split(' ')
  if (tag !== '[natsume]' || !event)
    return
  const source = events.get(event)
  if (!source)
    return
  let text = `[${source}] ${event}`
  if (event === 'airi-check') {
    if (!airiChecks.has(fields.join(' ')))
      return
    text += ' ' + fields.join(' ')
  }
  else if (event === 'desk-beat-state') {
    if (!/^listening=(true|false) permission=(unknown|granted|missing) failed=(true|false)$/.test(fields.join(' ')))
      return
    text += ' ' + fields.join(' ')
  }
  else if (event === 'chat-reading') {
    if (!/^result=(spoken|silent|stopped|superseded|blocked|late|rejected|failed|official-(?:on|unknown)|failed-(?:nokey|timeout|auth|quota|net|http))$/.test(fields.join(' ')))
      return
    text += ' ' + fields.join(' ')
  }
  else if (event === 'listen-state' && /^ready=(true|false)$/.test(fields[0] ?? '')) {
    text += ' ' + fields[0]
  }
  else if (event === 'channel-disconnected' && /^cause=(heartbeat-timeout|server-error|auth-rejected|announce-timeout|config-invalid|tls-not-supported|connect-timeout|auth-timeout|closed)$/.test(fields[0] ?? '')) {
    text += ' ' + fields[0]
  }
  else if (event === 'settings-sync') {
    const [state, why] = fields
    if (state !== 'state=offline' && state !== 'state=stopped')
      return
    text += ' ' + state
    if (why?.startsWith('why=') && syncReasons.has(why.slice(4)))
      text += ' ' + why
  }
  else if (event === 'stage-fault' && fields[0]?.startsWith('name=') && faults.has(fields[0].slice(5))) {
    text += ' ' + fields[0]
  }
  else if (event.endsWith('-restarting') || event.endsWith('-disabled') || event === 'stage-failed' || event === 'renderer-gone') {
    for (const field of fields.slice(0, 3)) {
      if (/^(?:failures|restarts)=\d{1,3}$|^cause=(?:exit:-?\d{1,3}|heartbeat|spawn-failed|body-failed|stage-fault|not-ready)$|^action=(?:disable|recreate)$/.test(field))
        text += ' ' + field
    }
  }
  else if (/^error=(Error|TypeError|RangeError|SyntaxError|AbortError)$/.test(fields[0] ?? '')) {
    text += ' ' + fields[0]
  }
  // Alternate fault codes can arrive every frame. Keep one timer per known code.
  // Each item of the self-check has its own state.
  return { key: event === 'stage-fault' ? text : event === 'airi-check' ? `${event} ${fields[0]}` : event, text }
}

export function localLog(home: string, output: Logger, write = append) {
  const pending: string[] = []
  const last = new Map<string, { text: string, at: number }>()
  let writing: Promise<void> | undefined
  let warnedAt = -Infinity

  async function drain(): Promise<void> {
    while (pending.length) {
      const batch = pending.splice(0).join('')
      try {
        await write(home, batch)
      }
      catch {
        const now = Date.now()
        if (now - warnedAt >= WINDOW_MS) {
          // Permit one immediate retry without letting persistent failures bypass throttling.
          last.clear()
          warnedAt = now
          try {
            output.warn('[natsume] local-log-write-failed')
          }
          catch {
            // The console may already be closed.
          }
        }
      }
    }
    writing = undefined
  }

  function enqueue(now: number, text: string): void {
    if (pending.length === QUEUE_SIZE)
      pending.shift()
    pending.push(`${new Date(now).toISOString()} ${text}\n`)
    writing ??= Promise.resolve().then(drain)
  }

  // Keep short outages in full. During a sustained burst only one trailing
  // timer exists, started by the first event that needs a summary.
  let channelAt = -Infinity
  let remaining = 3
  let count = 0
  let state: 'ready' | 'disconnected' = 'disconnected'
  let summaryTimer: ReturnType<typeof setTimeout> | undefined

  function summarize(): void {
    if (!count)
      return
    clearTimeout(summaryTimer)
    summaryTimer = undefined
    enqueue(channelAt, `[main] channel-summary count=${count} state=${state}`)
    count = 0
  }

  function channel(now: number, ready: boolean): boolean {
    if (now - channelAt >= WINDOW_MS || now < channelAt) {
      summarize()
      remaining = 3
    }
    channelAt = now
    if (remaining > 0) {
      remaining--
      return false
    }
    state = ready ? 'ready' : 'disconnected'
    count = Math.min(999_999, count + 1)
    summaryTimer ??= setTimeout(summarize, WINDOW_MS)
    return true
  }

  function save(line: string, childEvent?: string): void {
    const item = record(line, childEvent)
    if (!item)
      return
    const now = Date.now()
    const key = transitions.get(item.key) ?? item.key
    const previous = last.get(key)
    if (previous?.text === item.text && now >= previous.at && now - previous.at < WINDOW_MS)
      return
    last.set(key, { text: item.text, at: now })
    if (key === 'channel' && channel(now, item.key === 'channel-ready'))
      return
    if (item.key === 'listen-restarting') {
      // The new process must report readiness and ownership for itself.
      last.delete('listen-state')
      last.delete('ownership')
      last.delete('listening')
    }
    if (item.key === 'extension-stop')
      summarize()
    enqueue(now, item.text)
  }

  const logger: Logger = {
    info(line, childEvent) {
      output.info(line)
      save(line, childEvent)
    },
    warn(line) {
      output.warn(line)
      save(line)
    },
  }
  return {
    logger,
    save,
    async flush() {
      summarize()
      if (!writing)
        return
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([writing, new Promise<void>((resolve) => { timer = setTimeout(resolve, 250) })])
      clearTimeout(timer)
    },
  }
}
