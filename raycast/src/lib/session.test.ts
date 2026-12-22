import type { AskResult } from './ask'
import type { RunAskDeps } from './session'

import { describe, expect, it } from 'vitest'

import { AskSession } from './ask-session'
import { AskError } from './errors'
import { runAsk } from './session'
import { FakeChannel, ManualClock, MemoryLockFs, counterIds } from './test-support'

const TOKEN = 'secret-token-0123'

function makeDeps(clock: ManualClock, channel: FakeChannel, fs: MemoryLockFs, pid: number): RunAskDeps {
  return {
    clock,
    resolveToken: async () => ({ token: TOKEN, source: 'config' }),
    lock: { fs, path: '/support/ask.lock', pid, isAlive: () => true },
    channel: { createSocket: channel.createSocket, makeId: counterIds(`p${pid}`) },
  }
}

describe('runAsk: one question at a time', () => {
  it('lets the second question wait, and each gets its own answer', async () => {
    const clock = new ManualClock()
    const channel = new FakeChannel(clock, TOKEN)
    const fs = new MemoryLockFs()
    const done: string[] = []
    const phases: string[] = []
    channel.onAccepted = (socket, question) => {
      // The second question may be sent only after the first one has its answer.
      done.push(`sent:${question.text}`)
      clock.setTimeout(() => channel.answer(socket, { text: `答：${question.text}`, parentId: question.id, echo: question.text, complete: true }), 2000)
    }
    const first = runAsk('问题一', makeDeps(clock, channel, fs, 1)).then((result: AskResult) => {
      done.push(`answer:${result.text}`)
      return result
    })
    const second = runAsk('问题二', makeDeps(clock, channel, fs, 2), { onPhase: phase => phases.push(phase) }).then((result: AskResult) => {
      done.push(`answer:${result.text}`)
      return result
    })
    await clock.advanceAsync(10_000, 50)
    expect((await first).text).toBe('答：问题一')
    expect((await second).text).toBe('答：问题二')
    expect(done).toEqual(['sent:问题一', 'answer:答：问题一', 'sent:问题二', 'answer:答：问题二'])
    expect(phases[0]).toBe('queued')
    expect(fs.files.size).toBe(0)
  })

  it('gives the lock back when the question fails', async () => {
    const clock = new ManualClock()
    const channel = new FakeChannel(clock, TOKEN)
    channel.mode = 'refuse'
    const fs = new MemoryLockFs()
    const promise = runAsk('问题', makeDeps(clock, channel, fs, 1)).catch((error: { code: string }) => error.code)
    await clock.advanceAsync(5000, 50)
    expect(await promise).toBe('not-running')
    expect(fs.files.size).toBe(0)
  })

  it('does not ask without a token, and does not take the lock', async () => {
    const clock = new ManualClock()
    const channel = new FakeChannel(clock, TOKEN)
    const fs = new MemoryLockFs()
    const deps = makeDeps(clock, channel, fs, 1)
    deps.resolveToken = async () => {
      throw Object.assign(new Error('no-token'), { code: 'no-token' })
    }
    await expect(runAsk('问题', deps)).rejects.toMatchObject({ code: 'no-token' })
    expect(channel.sockets).toHaveLength(0)
    expect(fs.files.size).toBe(0)
  })

  it('does not ask an empty question', async () => {
    const clock = new ManualClock()
    const channel = new FakeChannel(clock, TOKEN)
    await expect(runAsk('  ', makeDeps(clock, channel, new MemoryLockFs(), 1))).rejects.toMatchObject({ code: 'empty' })
    expect(channel.sockets).toHaveLength(0)
  })
})

describe('AskSession: the state of a question', () => {
  function deps(ask: RunAskDeps['ask']): RunAskDeps {
    const clock = new ManualClock()
    const channel = new FakeChannel(clock, TOKEN)
    return { ...makeDeps(clock, channel, new MemoryLockFs(), 1), ask }
  }

  it('sends the question once, however many screens read it', async () => {
    let calls = 0
    const session = new AskSession('问', deps(async () => {
      calls += 1
      return { text: '答', parts: 1 }
    }))
    // A screen that draws again, or twice, only reads and listens.
    for (let i = 0; i < 5; i += 1) {
      session.getState()
      session.subscribe(() => {})()
    }
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(calls).toBe(1)
    expect(session.getState()).toEqual({ status: 'done', question: '问', text: '答' })
  })

  it('shows the first text while the answer is still coming, and the phases', async () => {
    const seen: string[] = []
    const session = new AskSession('问', deps(async (options) => {
      options.onPhase?.('authenticating')
      options.onUpdate?.('半')
      return { text: '半句', parts: 1 }
    }))
    session.subscribe(() => {
      const state = session.getState()
      seen.push(state.status === 'running' ? `running:${state.phase}:${state.text}` : state.status)
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(seen).toEqual(['running:authenticating:', 'running:receiving:半', 'done'])
  })

  it('keeps the code and the after-send mark of a failure, and the part that came', async () => {
    const session = new AskSession('问', deps(async (options) => {
      options.onUpdate?.('一半')
      throw new AskError('connection-lost', { afterSend: true })
    }))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(session.getState()).toEqual({ status: 'failed', question: '问', code: 'connection-lost', afterSend: true, partial: '一半' })
  })

  it('counts an error that is not an AskError as a server error', async () => {
    const session = new AskSession('问', deps(async () => {
      throw new Error('boom')
    }))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(session.getState()).toMatchObject({ status: 'failed', code: 'server-error', afterSend: false })
  })

  it('cancels the question that waits', async () => {
    const session = new AskSession('问', deps(options => new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'aborted' })))
    })))
    await new Promise(resolve => setTimeout(resolve, 5))
    session.cancel()
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(session.getState().status).toBe('failed')
  })
})
