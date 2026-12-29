/**
 * The other end of `natsume-tip` (`native/Tip.swift`): commands and requests go to its input, answers and
 * your clicks and keys come from its output, one JSON object on a line. An answer has the number of its
 * request.
 *
 * Nothing is sent again to a helper that was started again: a repeated paste or write would be wrong.
 */
import type { Helper } from '../watch/helpers'
import type { Scheduler } from '../watch/say'
import type { TypingDesk } from './dictation'
import type { PendingDeps, PendingView } from './pending'
import type { TipCommand } from './tip'

import process from 'node:process'

import { runHelper } from '../watch/helpers'

export const REQUEST_SECONDS = 3

export interface TipHelperEvents {
  /** Escape or Return while a preview waits. */
  key: (key: 'escape' | 'return') => void
  press: (panel: number, button: 'copy' | 'cancel') => void
  /** It restarted or gave up: what it showed and remembered is gone. */
  restarted: () => void
}

interface Answer {
  id?: unknown
  ready?: unknown
  key?: unknown
  panel?: unknown
  press?: unknown
  ok?: unknown
  target?: unknown
  count?: unknown
  snapshot?: unknown
  widths?: unknown
}

interface Waiting {
  answer: (value: Answer) => void
  fail: (error: Error) => void
  stop: () => void
}

export interface TipHelper {
  copy: PendingDeps['copy']
  desk: TypingDesk
  view: PendingView
  send: (command: TipCommand) => void
  stop: () => void
}

const integer = (value: unknown): number | undefined => (Number.isSafeInteger(value) ? value as number : undefined)

/** `spawn` starts the program and gives its lines. */
export function createTipHelper(
  spawn: (line: (line: string) => void, gaveUp: () => void) => Helper,
  time: Scheduler,
  events: TipHelperEvents,
): TipHelper {
  const waiting = new Map<number, Waiting>()
  let copying: number | undefined
  let last = 0
  let ready = false

  const failAll = (why: string): void => {
    for (const item of [...waiting.values()])
      item.fail(new Error(why))
  }

  const receive = (line: string): void => {
    let value: Answer | null
    try {
      value = JSON.parse(line) as Answer
    }
    catch {
      return
    }
    if (typeof value !== 'object' || value === null)
      return
    if (value.ready === true) {
      if (ready) {
        failAll('helper-restarted')
        events.restarted()
      }
      ready = true
      return
    }
    if (value.key === 'escape' || value.key === 'return') {
      events.key(value.key)
      return
    }
    const panel = integer(value.panel)
    if (panel !== undefined && (value.press === 'copy' || value.press === 'cancel')) {
      events.press(panel, value.press)
      return
    }
    const id = integer(value.id)
    if (id !== undefined)
      waiting.get(id)?.answer(value)
  }

  const helper = spawn(receive, () => {
    failAll('helper-gone')
    events.restarted()
  })
  const post = (message: object): void => helper.send(JSON.stringify(message))

  const ask = (request: Record<string, unknown>): Promise<Answer> => new Promise((resolve, reject) => {
    const id = ++last
    if (request.do === 'copy')
      copying = id
    const done = (): void => {
      if (copying === id)
        copying = undefined
      waiting.get(id)?.stop()
      waiting.delete(id)
    }
    waiting.set(id, {
      answer: (value) => {
        done()
        resolve(value)
      },
      fail: (error) => {
        if (copying === id && error.message === 'helper-timeout')
          post({ do: 'cancelCopy', id })
        done()
        reject(error)
      },
      stop: time.after(REQUEST_SECONDS, () => waiting.get(id)?.fail(new Error('helper-timeout'))),
    })
    post({ ...request, id })
  })

  return {
    send: post,
    copy: async (text, panel, expires) => {
      const deadline = Math.min(expires, time.now() + REQUEST_SECONDS)
      if (copying !== undefined || deadline <= time.now())
        return false
      const answer = await ask({ do: 'copy', text, panel, deadline })
      return time.now() < deadline && integer(answer.count) !== undefined
    },
    desk: {
      target: async () => integer((await ask({ do: 'target' })).target),
      same: async target => (await ask({ do: 'same', target })).ok === true,
      count: async () => integer((await ask({ do: 'count' })).count) ?? -1,
      save: async () => {
        const answer = await ask({ do: 'save' })
        const id = integer(answer.snapshot)
        const count = integer(answer.count)
        return id === undefined || count === undefined ? undefined : { id, count }
      },
      write: async (text, expected, snapshot) => integer((await ask({ do: 'write', text, expected, snapshot })).count),
      restore: async snapshot => (await ask({ do: 'restore', snapshot })).ok === true,
      drop: async (snapshot) => {
        await ask({ do: 'drop', snapshot })
      },
      paste: async target => (await ask({ do: 'paste', target })).ok === true,
    },
    view: {
      measure: async (chars) => {
        const { widths } = await ask({ do: 'measure', chars: chars.join('') })
        // In hundredths of a point, so that the line stays short.
        return Array.isArray(widths) ? widths.map(width => (typeof width === 'number' ? width / 100 : 0)) : []
      },
      draw: drawing => post({ do: 'pending', ...drawing }),
      close: (fade) => {
        if (copying !== undefined)
          waiting.get(copying)?.fail(new Error('panel-closed'))
        post({ do: 'pendingClose', fade })
      },
    },
    stop: () => {
      helper.stop()
      failAll('helper-stopped')
    },
  }
}

/** The program as it is built, with the colours of `theme.ts`. */
export function spawnTipHelper(executable: string, theme: object): (line: (line: string) => void, gaveUp: () => void) => Helper {
  return (line, gaveUp) => runHelper(executable, [String(process.pid), JSON.stringify(theme)], line, gaveUp, false)
}
