import type { AskResult } from './ask'
import type { RunAskDeps } from './session'

import { describe, expect, it } from 'vitest'

import { AskSession } from './ask-session'
import { AskError } from './errors'
import { BLOCKED_RECHECK_MS, runAsk } from './session'
import { FakeChannel, ManualClock, MemoryLockFs, counterIds, flushPromises } from './test-support'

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

  it.each(['first read', 'recheck delay', 'second read'])('releases the turn on cancellation during the %s', async (stage) => {
    const clock = new ManualClock()
    const channel = new FakeChannel(clock, TOKEN)
    const fs = new MemoryLockFs()
    const controller = new AbortController()
    let resolveRead!: (state: 'idle') => void
    let rejectRead!: (error: Error) => void
    const pending = new Promise<'idle'>((resolve, reject) => {
      resolveRead = resolve
      rejectRead = reject
    })
    let reads = 0
    const old = makeDeps(clock, channel, fs, 1)
    old.airiState = async () => {
      reads++
      return reads === 1 && stage !== 'first read' ? 'no-session' : pending
    }
    const first = runAsk('旧', old, {}, controller.signal).catch(error => error)
    await clock.advanceAsync(stage === 'second read' ? BLOCKED_RECHECK_MS : 0)
    expect(reads).toBe(stage === 'second read' ? 2 : 1)
    expect(clock.pendingTimers).toBe(stage === 'recheck delay' ? 1 : 0)

    const phases: string[] = []
    const next = runAsk('新', makeDeps(clock, channel, fs, 2), { onPhase: phase => phases.push(phase) })
    await flushPromises()
    expect(phases).toEqual(['queued'])
    controller.abort()
    await flushPromises()
    expect(fs.files.size).toBe(0)
    expect(clock.pendingTimers).toBe(1) // Only the lock poll remains.
    expect(await first).toMatchObject({ code: 'aborted', afterSend: false })

    await clock.advanceAsync(250)
    clock.advance(0)
    expect(channel.accepted.map(q => q.text)).toEqual(['新'])
    const owner = await fs.read(old.lock.path)
    expect(owner).toBeDefined()
    if (stage === 'first read')
      rejectRead(new Error('late failure'))
    else
      resolveRead('idle')
    await clock.advanceAsync(BLOCKED_RECHECK_MS)
    expect(await fs.read(old.lock.path)).toBe(owner)
    expect(reads).toBe(stage === 'second read' ? 2 : 1)
    expect(channel.accepted).toHaveLength(1)
    const { socket, id, text } = channel.accepted[0]!
    channel.answer(socket, { text: '答', parentId: id, echo: text, complete: true })
    await clock.advanceAsync(1000)
    expect((await next).text).toBe('答')
    expect(fs.files.size).toBe(0)
    expect(clock.pendingTimers).toBe(0)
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
      return { text: '答', parts: 1, confirmed: true }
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
      return { text: '半句', parts: 1, confirmed: true }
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

it.each(['connection-lost', 'no-answer', 'no-session', 'complete'] as const)('keeps the original %s result across a release failure', async (end) => {
  const clock = new ManualClock()
  const channel = new FakeChannel(clock, TOKEN)
  const fs = new MemoryLockFs()
  let removals = 0
  fs.remove = async () => {
    removals++
    throw new Error('cleanup failed')
  }
  const deps = makeDeps(clock, channel, fs, 1)
  if (end === 'no-session')
    deps.airiState = async () => 'no-session'
  channel.onAccepted = (socket, question) => {
    if (end === 'complete')
      channel.answer(socket, { text: '答', parentId: question.id, complete: true })
    if (end === 'connection-lost')
      clock.setTimeout(() => socket.dropConnection(), 1)
  }
  const result = runAsk('问', deps).catch(error => error)
  await clock.advanceAsync(91_000, 250)
  expect(removals).toBe(1)
  expect(channel.accepted).toHaveLength(end === 'no-session' ? 0 : 1)
  if (end === 'complete')
    expect(await result).toEqual({ text: '答', parts: 1, confirmed: true })
  else
    expect(await result).toMatchObject({ code: end, afterSend: end !== 'no-session' })
})

it('still propagates lock acquisition errors before sending', async () => {
  const clock = new ManualClock()
  const channel = new FakeChannel(clock, TOKEN)
  const fs = new MemoryLockFs()
  const failure = new Error('cannot acquire')
  fs.createExclusive = async () => { throw failure }
  await expect(runAsk('问', makeDeps(clock, channel, fs, 1))).rejects.toBe(failure)
  expect(channel.sockets).toHaveLength(0)
})

it('keeps a live turn across a connection retry, cold start and a late answer', async () => {
  const clock = new ManualClock()
  const channel = new FakeChannel(clock, TOKEN)
  const fs = new MemoryLockFs()
  channel.mode = 'hang'
  channel.consumers = false
  const first = runAsk('first', makeDeps(clock, channel, fs, 1))
  await clock.advanceAsync(3100, 100)
  channel.mode = 'open'
  await clock.advanceAsync(30_000, 100)
  channel.consumers = true
  await clock.advanceAsync(87_150, 250)
  expect(channel.refused).toHaveLength(30)
  expect(channel.accepted.map(q => q.text)).toEqual(['first'])

  const phases: string[] = []
  const second = runAsk('second', makeDeps(clock, channel, fs, 2), { onPhase: phase => phases.push(phase) })
  await clock.advanceAsync(500, 250)
  expect(channel.accepted.map(q => q.text)).toEqual(['first'])
  expect(phases).toEqual(['queued'])
  const question = channel.accepted[0]!
  channel.answer(question.socket, { text: 'one', echo: question.text, complete: true })
  await clock.advanceAsync(249)
  expect((await first).text).toBe('one')
  expect(channel.accepted).toHaveLength(1)
  await clock.advanceAsync(1)
  clock.advance(0)
  expect(channel.accepted.map(q => q.text)).toEqual(['first', 'second'])
  channel.answer(channel.accepted[1]!.socket, { text: 'two', echo: 'second', complete: true })
  await clock.advanceAsync(100)
  expect((await second).text).toBe('two')
  expect(clock.pendingTimers).toBe(0)
  expect(fs.files.size).toBe(0)
})

it.each(['busy', 'aborted'])('never opens the channel after a queue ends with %s', async (code) => {
  const clock = new ManualClock()
  const channel = new FakeChannel(clock, TOKEN)
  const fs = new MemoryLockFs()
  const deps = makeDeps(clock, channel, fs, 2)
  fs.files.set(deps.lock.path, { pid: 1, nonce: 'active' })
  const controller = new AbortController()
  const phases: string[] = []
  const next = runAsk('next', deps, { onPhase: phase => phases.push(phase) }, controller.signal).catch(error => error)
  await clock.advanceAsync(code === 'busy' ? 90_000 : 501, 250)
  if (code === 'aborted')
    controller.abort()
  expect(await next).toMatchObject({ code, afterSend: false })
  expect(phases).toEqual(['queued'])
  expect(channel.sockets).toHaveLength(0)
  expect(clock.pendingTimers).toBe(0)
  expect(fs.files.get(deps.lock.path)?.nonce).toBe('active')
})

it('opens AIRI before the question goes, sends it one time, and does not refuse it for the chat of that moment', async () => {
  const clock = new ManualClock()
  const channel = new FakeChannel(clock, TOKEN)
  const deps = makeDeps(clock, channel, new MemoryLockFs(), 1)
  // The app was just opened: its chat has no model yet.
  deps.airiState = async () => 'no-model'
  let launches = 0
  deps.launch = async (_signal, onOpening) => {
    launches++
    onOpening?.()
    return clock.now() + 20_000
  }
  channel.onAccepted = (socket, question) => channel.answer(socket, { text: '答', parentId: question.id, complete: true })
  const phases: string[] = []
  const done = runAsk('问', deps, { onPhase: phase => phases.push(phase) })
  await clock.advanceAsync(5000)
  expect((await done).text).toBe('答')
  expect(launches).toBe(1)
  expect(phases[0]).toBe('opening-airi')
  expect(channel.accepted.map(question => question.text)).toEqual(['问'])
})
