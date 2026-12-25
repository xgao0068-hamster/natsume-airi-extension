/**
 * The helper that reads and writes Reminders and Calendar: `reminders.swift`, the same source as the helper of
 * Hammerspoon, built into an application of its own. It is started with `open`, so that macOS asks for that
 * application and not for AIRI, which has no usage text for this data and would be refused without a prompt.
 *
 * It answers in a file. The file holds titles, so it is in a folder of its own that goes right after.
 */
import type { AgendaEntity } from '../shared/desk'

import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type HelperResult
  = | { ok: true, data: Record<string, unknown> }
    /** `denied`, `timeout`, `launch`, `noresult`, or an error of the helper. */
    | { ok: false, error: string, detail?: string }

export type RunHelper = (args: string[], timeoutMs: number) => Promise<HelperResult>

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

/** What the helper wrote. `undefined` when it is no answer. */
export function parseAnswer(text: string): HelperResult | undefined {
  try {
    const value = JSON.parse(text) as Record<string, unknown>
    if (value.ok === true)
      return { ok: true, data: value }
    if (value.ok === false)
      return { ok: false, error: word(value.error, 32) ?? 'unknown', ...(typeof value.detail === 'string' ? { detail: value.detail.slice(0, 64) } : {}) }
  }
  catch {
    // Not written, or cut off.
  }
  return undefined
}

export function createHelper(application: string): RunHelper {
  return async (args, timeoutMs) => {
    let folder: string | undefined
    try {
      folder = await mkdtemp(join(tmpdir(), 'natsume-events-'))
      const out = join(folder, 'out.json')
      const failed = await new Promise<{ killed: boolean } | undefined>(resolve => execFile(
        '/usr/bin/open',
        ['-W', '-g', '-n', '-a', application, '--args', ...args, '--out', out],
        { timeout: timeoutMs },
        error => resolve(error ? { killed: error.killed === true } : undefined),
      ))
      // The answer comes before the exit code: `open` can fail to wait for a helper that already ended. A second
      // try would make a reminder or an event twice.
      const answer = parseAnswer(await readFile(out, 'utf8').catch(() => ''))
      if (answer)
        return answer
      return { ok: false, error: failed ? (failed.killed ? 'timeout' : 'launch') : 'noresult' }
    }
    catch {
      return { ok: false, error: 'launch' }
    }
    finally {
      if (folder !== undefined)
        await rm(folder, { recursive: true, force: true }).catch(() => {})
    }
  }
}

/** `full`, `write`, `denied`, `restricted`, `undetermined`, or `unknown`. */
export function accessOf(data: Record<string, unknown>, entity: AgendaEntity): string {
  return word(data[entity], 16) ?? 'unknown'
}
