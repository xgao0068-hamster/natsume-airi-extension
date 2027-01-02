import type { AskPhase, AskResult, AskSocketHandlers } from './ask-client'
import type { AskError } from './errors'

import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { controlChannel } from '../../../extension/shared'
import { askLine, askNatsume, exceedsQuestionLimit, FIRST_LINE_MS } from './ask-client'
import { MAX_LINE_BYTES } from './control'
import { unixAskConnect } from './control-net'
import { flushPromises, ManualClock } from './test-support'

const QUESTION = '今天的天气怎么样？'

/** One question on a connection that the test drives by hand. */
function start(options: { opened?: boolean, signal?: AbortSignal } = {}) {
  const clock = new ManualClock()
  const written: string[] = []
  const phases: AskPhase[] = []
  const updates: string[] = []
  const outcome: { result?: AskResult, error?: AskError } = {}
  const socket = { handlers: undefined as AskSocketHandlers | undefined, closed: false }
  const controller = new AbortController()
  void askNatsume({
    text: QUESTION,
    opened: options.opened ?? false,
    clock,
    signal: options.signal ?? controller.signal,
    connect: (handlers) => {
      socket.handlers = handlers
      return { write: text => written.push(text), close: () => { socket.closed = true } }
    },
    onPhase: phase => phases.push(phase),
    onUpdate: answer => updates.push(answer),
  }).then(
    result => Object.assign(outcome, { result }),
    (error: AskError) => Object.assign(outcome, { error }),
  )
  return {
    clock,
    written,
    phases,
    updates,
    outcome,
    socket,
    controller,
    connected: () => socket.handlers!.connected(),
    line: (value: Record<string, unknown>) => socket.handlers!.line(JSON.stringify({ v: 1, ...value })),
    close: (reason?: 'not-running' | 'denied') => socket.handlers!.closed(reason),
  }
}

const failed = (error: AskError | undefined) => ({ code: error?.code, afterSend: error?.afterSend })

describe('ask: the line of a question', () => {
  it('is written once, with the text as it was typed, and is a line that the extension takes', async () => {
    const t = start()
    t.connected()
    t.connected()
    expect(t.written).toEqual([askLine(QUESTION, false)])
    expect(JSON.parse(t.written[0]!)).toEqual({ v: 1, type: 'ask', protocol: 1, text: QUESTION })
    expect(controlChannel.parse(t.written[0]!.trimEnd()).ok).toBe(true)
    expect(controlChannel.parse(askLine(QUESTION, true).trimEnd()).ok).toBe(true)
  })

  it('has the size limit of one line of the control socket', () => {
    const bytes = (text: string) => new TextEncoder().encode(text).byteLength
    const room = MAX_LINE_BYTES - (bytes(askLine('', true)) - 1)
    for (const opened of [false, true])
      expect(controlChannel.parse(askLine('x'.repeat(room), opened).trimEnd()).ok).toBe(true)
    expect(exceedsQuestionLimit('x'.repeat(room))).toBe(false)
    expect(exceedsQuestionLimit('x'.repeat(room + 1))).toBe(true)
    expect(controlChannel.parse(askLine('x'.repeat(room + 1), true).trimEnd())).toMatchObject({ ok: false, reason: 'too-large' })
  })
})

describe('ask: what the extension says', () => {
  it('shows each stage, the text so far, and the end', async () => {
    const t = start()
    t.connected()
    t.line({ ask: 'queued', ahead: 2 })
    t.line({ ask: 'queued', ahead: 0 })
    t.line({ ask: 'waiting-ready' })
    t.line({ ask: 'sent' })
    t.line({ ask: 'update', text: '一' })
    t.line({ ask: 'something-new' })
    t.line({ ask: 'done', text: '一\n\n二', confirmed: true })
    await flushPromises()
    expect(t.phases).toEqual(['queued', 'connecting', 'waiting-ready', 'waiting-answer', 'receiving'])
    expect(t.updates).toEqual(['一', '一\n\n二'])
    expect(t.outcome.result).toEqual({ text: '一\n\n二', confirmed: true })
    expect(t.socket.closed).toBe(true)
    expect(t.clock.pendingTimers).toBe(0)
  })

  it('gives the failure of the extension, with its mark of the send', async () => {
    const t = start()
    t.connected()
    t.line({ ask: 'failed', code: 'no-answer', afterSend: true })
    await flushPromises()
    expect(failed(t.outcome.error)).toEqual({ code: 'no-answer', afterSend: true })
  })

  it.each([
    [{ ok: false, reason: 'invalid' }, 'update-extension'],
    [{ ok: false, reason: 'bad-json' }, 'update-extension'],
    [{ ok: false, reason: 'version', protocol: 0 }, 'update-extension'],
    [{ ok: false, reason: 'version', protocol: 2 }, 'update-raycast'],
    [{ ok: false, reason: 'busy' }, 'busy'],
    [{ ok: false, reason: 'too-many' }, 'busy'],
    [{ ok: false, reason: 'too-large' }, 'too-long'],
    [{ ok: false, reason: 'not-ready' }, 'not-ready'],
    [{ ask: 'failed', code: 'a-new-one', afterSend: false }, 'update-raycast'],
  ])('tells %o as "%s", and does not stay silent', async (reply, code) => {
    const t = start()
    t.connected()
    t.line(reply)
    await flushPromises()
    expect(failed(t.outcome.error)).toEqual({ code, afterSend: false })
    expect(t.written).toHaveLength(1)
  })

  it('says that she does not answer when no line comes, and waits as long as it takes after one', async () => {
    const silent = start()
    silent.connected()
    silent.clock.advance(FIRST_LINE_MS)
    await flushPromises()
    expect(failed(silent.outcome.error)).toEqual({ code: 'no-reply', afterSend: false })

    const queued = start()
    queued.connected()
    queued.line({ ask: 'queued', ahead: 3 })
    queued.clock.advance(600_000)
    await flushPromises()
    expect(queued.outcome).toEqual({})
  })
})

describe('ask: a connection that ends', () => {
  it.each(['not-running', 'denied'] as const)('says "%s" when the line was never written', async (reason) => {
    const t = start()
    t.close(reason)
    await flushPromises()
    expect(failed(t.outcome.error)).toEqual({ code: reason, afterSend: false })
  })

  it('says that a question that did not go was not sent: she restarted', async () => {
    const t = start()
    t.connected()
    t.line({ ask: 'queued', ahead: 1 })
    t.close()
    await flushPromises()
    expect(failed(t.outcome.error)).toEqual({ code: 'restarted', afterSend: false })
  })

  it('counts a question as out from the word `sent`, and does not write it again', async () => {
    const t = start()
    t.connected()
    t.line({ ask: 'sent' })
    t.close()
    await flushPromises()
    expect(failed(t.outcome.error)).toEqual({ code: 'connection-lost', afterSend: true })
    expect(t.written).toHaveLength(1)
  })

  it('keeps the text that came, as unconfirmed', async () => {
    const t = start()
    t.connected()
    t.line({ ask: 'sent' })
    t.line({ ask: 'update', text: '半句' })
    t.close()
    await flushPromises()
    expect(t.outcome.result).toEqual({ text: '半句', confirmed: false })
  })
})

describe('ask: cancel', () => {
  it.each([
    [[], false],
    [[{ ask: 'queued', ahead: 1 }], false],
    [[{ ask: 'sent' }], true],
    [[{ ask: 'sent' }, { ask: 'waiting-ready' }], false],
  ] as const)('closes the connection after %o, and says whether the question was out: %s', async (lines, afterSend) => {
    const t = start()
    t.connected()
    for (const line of lines)
      t.line(line)
    t.controller.abort()
    await flushPromises()
    expect(failed(t.outcome.error)).toEqual({ code: 'aborted', afterSend })
    expect(t.socket.closed).toBe(true)
    expect(t.clock.pendingTimers).toBe(0)
  })

  it('opens no connection when it was cancelled already', async () => {
    const controller = new AbortController()
    controller.abort()
    const t = start({ signal: controller.signal })
    await flushPromises()
    expect(t.socket.handlers).toBeUndefined()
    expect(failed(t.outcome.error)).toEqual({ code: 'aborted', afterSend: false })
  })
})

describe('ask: the Unix socket', () => {
  it('gives the lines of one connection, and says when nobody listens', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'na-'))
    const path = join(dir, 's')
    const server = createServer(socket => socket.once('data', () => socket.end('{"v":1,"ask":"sent"}\n{"v":1,"ask":"done","text":"答","confirmed":true}\n')))
    try {
      const run = (): Promise<{ lines: string[], reason?: string }> => new Promise((resolve) => {
        const lines: string[] = []
        const connection = unixAskConnect(path)({
          connected: () => connection.write('x\n'),
          line: line => lines.push(line),
          closed: reason => resolve({ lines, reason }),
        })
      })
      expect(await run()).toEqual({ lines: [], reason: 'not-running' })
      await new Promise<void>(resolve => server.listen(path, resolve))
      expect((await run()).lines).toEqual(['{"v":1,"ask":"sent"}', '{"v":1,"ask":"done","text":"答","confirmed":true}'])
    }
    finally {
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
