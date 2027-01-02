/**
 * The helper that reads and writes Reminders and Calendar: `reminders.swift`, built into an application of its
 * own. It is started with `open`, so that macOS asks for that application and not for AIRI, which has no usage
 * text for this data and would be refused without a prompt.
 *
 * It stays open while its connection does: we listen on a socket of our own, start it, and it connects back.
 * It then sends the whole list again whenever something changed. `docs/agenda-protocol.md` has the messages.
 */
import type { AgendaEntity } from '../shared/desk'
import type { Buffer } from 'node:buffer'
import type { Socket } from 'node:net'
import type { Scheduler } from './say'

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type HelperResult
  = | { ok: true, data: Record<string, unknown> }
    /** `denied`, `timeout`, `launch`, `noresult`, or an error of the helper. */
    | { ok: false, error: string, detail?: string }

export type RunHelper = (args: string[], timeoutMs: number) => Promise<HelperResult>

/** One connection to the helper, or the connection that is made anew when it ends. */
export interface AgendaLink {
  /** Sends one command on the connection. */
  run: RunHelper
  close: () => void
}

export interface Reminder {
  id: string
  title: string
  due?: number
  allDay?: boolean
}

export interface AgendaEvent {
  id: string
  title?: string
  start: number
  end?: number
  allDay?: boolean
  link?: string
  /** Where it is: the line for your way back reads it. */
  loc?: string
}

/** The whole of what the helper knows. A list is absent when it may not be read. */
export interface AgendaSnapshot {
  /** `full`, `write`, `denied`, `restricted`, `undetermined`, or `unknown`. */
  access: Record<AgendaEntity, string>
  /** Today and tomorrow, also what has ended. */
  events?: AgendaEvent[]
  /** Every event could be read. A list that lost one is no proof of a free day. */
  whole?: boolean
  /** What is due today or was due before, and what has no time. */
  reminders?: Reminder[]
}

const word = (value: unknown, max: number): string | undefined => typeof value === 'string' ? value.slice(0, max) : undefined
const time = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
const list = (data: Record<string, unknown>): Array<Record<string, unknown>> =>
  Array.isArray(data.items) ? data.items.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null) : []

export function parseReminders(data: Record<string, unknown>): Reminder[] {
  return list(data).flatMap((item) => {
    const id = word(item.id, 200)
    if (!id)
      return []
    const due = time(item.due)
    return [{ id, title: word(item.title, 200) ?? '', ...(due === undefined ? {} : { due }), ...(item.allDay === true ? { allDay: true } : {}) }]
  })
}

export function parseEvents(data: Record<string, unknown>): AgendaEvent[] {
  return list(data).flatMap((item) => {
    const id = word(item.id, 200)
    const start = time(item.start)
    if (id === undefined || start === undefined)
      return []
    const title = word(item.title, 120)
    const end = time(item.end)
    const link = word(item.link, 2049)
    const loc = word(item.loc, 120)
    return [{ id, start, ...(title ? { title } : {}), ...(end === undefined ? {} : { end }), ...(item.allDay === true ? { allDay: true } : {}), ...(link ? { link } : {}), ...(loc ? { loc } : {}) }]
  })
}

/** The meeting services whose links a click may open, as in `calendar.lua` and in `meetRe` of the helper. */
export const MEETING_HOSTS = ['zoom.us', 'zoom.com.cn', 'teams.microsoft.com', 'teams.live.com', 'meet.google.com', 'meeting.tencent.com', 'voovmeeting.com'] as const

/** The link as it is when it is of a known meeting service, else `undefined`. */
export function joinLink(link: unknown): string | undefined {
  // eslint-disable-next-line no-control-regex
  if (typeof link !== 'string' || link.length > 2048 || /[\s\u0000-\u001F\u007F]/.test(link))
    return undefined
  const found = /^([a-z][\w+.-]*):\/\/([^/?#]*)/i.exec(link)
  if (!found)
    return undefined
  const scheme = found[1]!.toLowerCase()
  const authority = found[2]!
  if ((scheme !== 'http' && scheme !== 'https') || authority === '' || authority.includes('@'))
    return undefined
  const host = authority.replace(/:\d*$/, '').toLowerCase()
  if (!/^[a-z0-9.-]+$/.test(host))
    return undefined
  return MEETING_HOSTS.some(known => host === known || host.endsWith(`.${known}`)) ? link : undefined
}

const isWhole = (items: unknown[], events: AgendaEvent[]): boolean => items.length === events.length
  && (items as Array<Record<string, unknown>>).every(item => item.allDay === undefined || typeof item.allDay === 'boolean')
  && events.every(event => event.end !== undefined && event.end >= event.start)

export function parseSnapshot(data: Record<string, unknown>): AgendaSnapshot {
  const access = (typeof data.access === 'object' && data.access !== null ? data.access : {}) as Record<string, unknown>
  const of = (entity: AgendaEntity): string => word(access[entity], 16) ?? 'unknown'
  const events = of('events') === 'full' && Array.isArray(data.events) ? parseEvents({ items: data.events }) : undefined
  return {
    access: { events: of('events'), reminders: of('reminders') },
    ...(events ? { events, whole: isWhole(data.events as unknown[], events) } : {}),
    ...(of('reminders') === 'full' && Array.isArray(data.reminders) ? { reminders: parseReminders({ items: data.reminders }) } : {}),
  }
}

function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  }
  catch {
    return undefined
  }
}

/** One reply of the helper. `undefined` when it is no answer. */
export function parseAnswer(text: string): HelperResult | undefined {
  const value = parseLine(text)
  if (value?.ok === true)
    return { ok: true, data: value }
  if (value?.ok === false)
    return { ok: false, error: word(value.error, 32) ?? 'unknown', ...(typeof value.detail === 'string' ? { detail: value.detail.slice(0, 64) } : {}) }
  return undefined
}

export const READ_TIMEOUT_MS = 15_000
/** The first prompt of macOS waits for you. */
export const AUTH_TIMEOUT_MS = 95_000

/** The helper connects this soon after its start, or not at all. */
export const CONNECT_MS = 15_000

/** The data folder of the extension. The socket is there for the moment in which the helper connects. */
export const dataFolder = (): string => join(homedir(), 'Library', 'Application Support', 'natsume')

/** `open` starts the application apart from us, so macOS asks for it by its own name. */
const openApplication = (application: string, args: string[], failed: () => void): void => {
  execFile('/usr/bin/open', ['-g', '-n', '-a', application, '--args', ...args], (error) => {
    if (error)
      failed()
  })
}

export interface OpenHelperOptions {
  application: string
  folder?: string
  launch?: typeof openApplication
  /** A new list of the helper. */
  snapshot?: (data: Record<string, unknown>) => void
  /** The connection ended, or never came. Not called after `close`. */
  closed?: () => void
}

/**
 * Starts one helper and talks to it. The socket can be opened by this user only, it takes only who says the
 * token that this helper got, and it is closed to others as soon as that one is there.
 */
export function openHelper({ application, folder = dataFolder(), launch = openApplication, snapshot, closed }: OpenHelperOptions): AgendaLink {
  const token = randomBytes(16).toString('hex')
  // Short: the path of a socket of macOS has 103 bytes at most.
  const path = join(folder, `ev-${token.slice(0, 8)}.sock`)
  const pending = new Map<number, (result: HelperResult) => void>()
  /** Commands that wait for the helper to be there. */
  let unsent: string[] = []
  let peer: Socket | undefined
  let count = 0
  let over = false

  const server = createServer((socket) => {
    let text = ''
    socket.setEncoding('utf8')
    // Its end comes as `close`.
    socket.on('error', () => {})
    socket.on('data', (chunk: string | Buffer) => {
      text += String(chunk)
      const lines = text.split('\n')
      text = lines.pop()!
      for (const line of lines) {
        const value = parseLine(line)
        if (socket === peer) {
          if (value?.type === 'snapshot')
            snapshot?.(value)
          else if (value?.type === 'reply' && typeof value.id === 'number')
            answered(value.id, parseAnswer(line))
        }
        else if (!peer && !over && value?.type === 'hello' && value.token === token) {
          peer = socket
          clearTimeout(late)
          server.close()
          socket.on('close', () => end('noresult', true))
          socket.write(unsent.join(''))
          unsent = []
        }
        else {
          return void socket.destroy()
        }
      }
    })
  })

  const answered = (id: number, answer: HelperResult | undefined): void => {
    if (answer)
      pending.get(id)?.(answer)
  }

  /** `error` is what the commands that got no answer are told. */
  const end = (error: string, tell: boolean): void => {
    if (over)
      return
    over = true
    clearTimeout(late)
    server.close()
    peer?.destroy()
    for (const done of [...pending.values()])
      done({ ok: false, error })
    if (tell)
      closed?.()
  }

  const late = setTimeout(() => end('launch', true), CONNECT_MS)
  server.on('error', () => end('launch', true))
  void mkdir(folder, { recursive: true, mode: 0o700 }).then(() => {
    if (over)
      return
    server.listen(path, () => {
      void chmod(path, 0o600).then(() => {
        if (!over)
          launch(application, ['--connect', path, '--token', token], () => end('launch', true))
      }).catch(() => end('launch', true))
    })
  }).catch(() => end('launch', true))

  return {
    run: (args, timeoutMs) => new Promise((resolve) => {
      if (over)
        return resolve({ ok: false, error: 'launch' })
      const id = ++count
      const done = (result: HelperResult): void => {
        clearTimeout(timer)
        pending.delete(id)
        resolve(result)
      }
      const timer = setTimeout(done, timeoutMs, { ok: false, error: 'timeout' })
      pending.set(id, done)
      const line = `${JSON.stringify({ id, args })}\n`
      if (peer)
        peer.write(line)
      else
        unsent.push(line)
    }),
    close: () => end('noresult', false),
  }
}

/** For a command now and then: a helper of its own, which ends with the answer. */
export function createHelper(application: string, open = openHelper): RunHelper {
  return async (args, timeoutMs) => {
    const link = open({ application })
    try {
      return await link.run(args, timeoutMs)
    }
    finally {
      link.close()
    }
  }
}

/** A helper that lived this long ended for a reason of its own, and is started again at once. */
export const STEADY_SECONDS = 60
/** Two in a row ended sooner, or did not come: the next start waits this long. */
export const RETRY_SECONDS = 5 * 60

/**
 * The connection that stays. `heard` gets each new list, and `undefined` when the connection ended: from then
 * on nothing is known until the next helper says it.
 */
export function watchHelper(
  open: (on: Required<Pick<OpenHelperOptions, 'snapshot' | 'closed'>>) => AgendaLink,
  time: Scheduler,
  heard: (snapshot: AgendaSnapshot | undefined) => void,
): AgendaLink {
  let link: AgendaLink
  let cancel: (() => void) | undefined
  let short = 0
  const start = (): void => {
    let since: number | undefined
    link = open({
      snapshot: (data) => {
        since ??= time.now()
        heard(parseSnapshot(data))
      },
      closed: () => {
        short = since !== undefined && time.now() - since >= STEADY_SECONDS ? 0 : short + 1
        heard(undefined)
        cancel = time.after(short > 1 ? RETRY_SECONDS : 1, start)
      },
    })
  }
  start()
  return {
    run: (args, timeoutMs) => link.run(args, timeoutMs),
    close: () => {
      cancel?.()
      link.close()
    },
  }
}
