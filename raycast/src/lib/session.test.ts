import type { AskConnect, AskSocketHandlers } from './ask-client'
import type { RunAskDeps } from './session'

import { describe, expect, it, vi } from 'vitest'

import { AskSession } from './ask-session'
import { AskError } from './errors'
import { runAsk } from './session'
import { fakeExtension, flushPromises, ManualClock } from './test-support'

/** A connection that the test drives by hand. */
function byHand() {
  const written: string[] = []
  const connections: AskSocketHandlers[] = []
  const connect: AskConnect = (handlers) => {
    connections.push(handlers)
    return { write: text => written.push(text), close: () => {} }
  }
  return {
    written,
    connections,
    connect,
    line: (value: Record<string, unknown>) => connections.at(-1)!.line(JSON.stringify({ v: 1, ...value })),
  }
}

describe('runAsk: from the screen to the answer', () => {
  it('asks two questions of two commands one after the other, and each gets its own answer', async () => {
    const clock = new ManualClock()
    const extension = fakeExtension(clock)
    await clock.advanceAsync(10)
    const deps = { clock, connect: extension.connect }
    const order: string[] = []
    const answers: string[] = []
    const phases: string[] = []
    // When the queue hands a `done` to its connection. The command reads it some microtasks later, and the queue
    // does not wait for that before it sends the next question.
    const submit = extension.queue.submit.bind(extension.queue)
    vi.spyOn(extension.queue, 'submit').mockImplementation((question, tell) => submit(question, (event) => {
      tell(event)
      if (event.ask === 'done')
        order.push(`done:${question.text}`)
    }))
    extension.official.onAccepted = (question) => {
      order.push(`sent:${question.text}`)
      clock.setTimeout(() => extension.official.answer(question.socket, { text: `答：${question.text}`, echo: question.text, complete: true }), 2000)
    }
    const first = runAsk('问题一', deps).then((result) => {
      answers.push(result.text)
      return result
    })
    const second = runAsk('问题二', deps, { onPhase: phase => phases.push(phase) }).then((result) => {
      answers.push(result.text)
      return result
    })
    await clock.advanceAsync(10_000, 50)
    expect((await first).text).toBe('答：问题一')
    expect((await second).text).toBe('答：问题二')
    expect(answers).toEqual(['答：问题一', '答：问题二'])
    expect(order).toEqual(['sent:问题一', 'done:问题一', 'sent:问题二', 'done:问题二'])
    expect(phases.slice(0, 2)).toEqual(['connecting', 'queued'])
  })

  it('refuses an empty or too long question before it calls anybody', async () => {
    const t = byHand()
    let launches = 0
    const deps: RunAskDeps = { clock: new ManualClock(), connect: t.connect, launch: async () => (launches += 1, false) }
    await expect(runAsk('  ', deps)).rejects.toMatchObject({ code: 'empty' })
    await expect(runAsk('x'.repeat(20_000), deps)).rejects.toMatchObject({ code: 'too-long' })
    expect(launches).toBe(0)
    expect(t.connections).toHaveLength(0)
  })

  it('opens AIRI before the question goes, and says that it did', async () => {
    const t = byHand()
    const phases: string[] = []
    let open!: (opened: boolean) => void
    const result = runAsk('问', {
      clock: new ManualClock(),
      connect: t.connect,
      launch: (_signal, onOpening) => {
        onOpening?.()
        return new Promise((resolve) => {
          open = resolve
        })
      },
    }, { onPhase: phase => phases.push(phase) })
    await flushPromises()
    expect(t.connections).toHaveLength(0)
    open(true)
    await flushPromises()
    t.connections[0]!.connected()
    expect(JSON.parse(t.written[0]!)).toMatchObject({ text: '问', opened: true })
    t.line({ ask: 'done', text: '在。', confirmed: true })
    expect(await result).toEqual({ text: '在。', confirmed: true })
    expect(phases).toEqual(['opening-airi', 'connecting'])
  })

  it('hands nothing over when it was cancelled while AIRI opened', async () => {
    const t = byHand()
    const controller = new AbortController()
    const result = runAsk('问', {
      clock: new ManualClock(),
      connect: t.connect,
      launch: async () => {
        controller.abort()
        return true
      },
    }, {}, controller.signal)
    await expect(result).rejects.toMatchObject({ code: 'aborted', afterSend: false })
    expect(t.connections).toHaveLength(0)
  })
})

describe('AskSession: the state of a question', () => {
  function session() {
    const t = byHand()
    const one = new AskSession('问', { clock: new ManualClock(), connect: t.connect })
    return { t, one }
  }

  it('sends the question once, however many screens read it', async () => {
    const { t, one } = session()
    const seen: string[] = []
    one.subscribe(() => seen.push(one.getState().status))
    one.subscribe(() => one.getState())
    await flushPromises()
    t.connections[0]!.connected()
    one.getState()
    expect(t.connections).toHaveLength(1)
    expect(t.written).toHaveLength(1)
    t.line({ ask: 'done', text: '答', confirmed: true })
    await flushPromises()
    expect(one.getState()).toEqual({ status: 'done', question: '问', text: '答' })
    expect(seen.at(-1)).toBe('done')
  })

  it('shows the first text while the answer is still coming', async () => {
    const { t, one } = session()
    await flushPromises()
    t.connections[0]!.connected()
    t.line({ ask: 'sent' })
    expect(one.getState()).toMatchObject({ status: 'running', phase: 'waiting-answer', text: '' })
    t.line({ ask: 'update', text: '一半' })
    expect(one.getState()).toMatchObject({ status: 'running', phase: 'receiving', text: '一半' })
  })

  it('keeps the code and the after-send mark of a failure, and the part that came', async () => {
    const { t, one } = session()
    await flushPromises()
    t.connections[0]!.connected()
    t.line({ ask: 'sent' })
    t.line({ ask: 'update', text: '一半' })
    t.line({ ask: 'failed', code: 'server-error', afterSend: true })
    await flushPromises()
    expect(one.getState()).toEqual({ status: 'failed', question: '问', code: 'server-error', afterSend: true, partial: '一半' })
  })

  it('counts an error that is not an AskError as a server error', async () => {
    const one = new AskSession('问', {
      clock: new ManualClock(),
      connect: () => {
        throw new Error('boom')
      },
    })
    await flushPromises()
    expect(one.getState()).toMatchObject({ status: 'failed', code: 'server-error' })
    expect(new AskError('aborted').afterSend).toBe(false)
  })

  it('cancels the question that waits', async () => {
    const { t, one } = session()
    await flushPromises()
    t.connections[0]!.connected()
    t.line({ ask: 'queued', ahead: 1 })
    one.cancel()
    await flushPromises()
    expect(one.getState()).toMatchObject({ status: 'failed', code: 'aborted', afterSend: false })
  })
})
