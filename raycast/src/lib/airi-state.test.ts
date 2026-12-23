import type { AiriState } from './control'
import type { FakeSocket } from './test-support'

import { describe, expect, it } from 'vitest'

import { ASK_LIMITS, askNatsume } from './ask'
import { BLOCKED_RECHECK_MS, runAsk } from './session'
import { FakeChannel, ManualClock, MemoryLockFs, counterIds } from './test-support'

const TOKEN = 'secret-token-0123'
const QUESTION = '在吗'

/** One question with a state that the test chooses for each time of the clock. */
function ask(state: (now: number) => AiriState, options: { wasIdle?: boolean, answerAfterMs?: number } = {}) {
  const clock = new ManualClock()
  const channel = new FakeChannel(clock, TOKEN)
  let asked = 0
  if (options.answerAfterMs !== undefined) {
    channel.onAccepted = (socket: FakeSocket, question) => {
      clock.setTimeout(() => channel.answer(socket, { text: '在。', parentId: question.id, echo: question.text, complete: true }), options.answerAfterMs!)
    }
  }
  const outcome: { done?: string, at?: number } = {}
  void askNatsume({
    text: QUESTION,
    token: TOKEN,
    clock,
    createSocket: channel.createSocket,
    makeId: counterIds(),
    airi: {
      wasIdle: options.wasIdle ?? true,
      state: async () => {
        asked += 1
        return state(clock.now())
      },
    },
  }).then(
    result => Object.assign(outcome, { done: result.text, at: clock.now() }),
    (error: { code: string }) => Object.assign(outcome, { done: error.code, at: clock.now() }),
  )
  return { clock, channel, outcome, asked: () => asked }
}

describe('a turn that fails in the official app', () => {
  it('is said shortly after it stops answering, and the question is not sent again', async () => {
    const t = ask(now => now < 5000 ? 'answering' : 'idle')
    await t.clock.advanceAsync(20_000, 100)
    expect(t.outcome.done).toBe('airi-failed')
    expect(t.outcome.at).toBeLessThan(15_000)
    expect(t.channel.accepted).toHaveLength(1)
  })

  it('is said after a longer time when no answering was seen', async () => {
    const t = ask(() => 'idle')
    await t.clock.advanceAsync(ASK_LIMITS.idleMs, 100)
    expect(t.outcome.done).toBeUndefined()
    await t.clock.advanceAsync(3 * ASK_LIMITS.statePollMs, 100)
    expect(t.outcome.done).toBe('airi-failed')
  })

  it('takes the longer time when another turn ran before the question', async () => {
    const t = ask(now => now < 5000 ? 'answering' : 'idle', { wasIdle: false })
    await t.clock.advanceAsync(25_000, 100)
    expect(t.outcome.done).toBeUndefined()
  })
})

describe('a turn that is only slow', () => {
  it('waits for an answer that comes after a long tool call', async () => {
    const t = ask(now => now < 2000 ? 'idle' : 'answering', { answerAfterMs: 70_000 })
    await t.clock.advanceAsync(80_000, 100)
    expect(t.outcome.done).toBe('在。')
  })

  it('waits while the app prepares the turn', async () => {
    const t = ask(now => now < 25_000 ? 'idle' : 'answering', { answerAfterMs: 45_000 })
    await t.clock.advanceAsync(50_000, 100)
    expect(t.outcome.done).toBe('在。')
  })

  it('never counts an unknown state, as with an older extension', async () => {
    const t = ask(() => 'unknown')
    await t.clock.advanceAsync(ASK_LIMITS.answerTimeoutMs - 1000, 100)
    expect(t.outcome.done).toBeUndefined()
    await t.clock.advanceAsync(2000, 100)
    expect(t.outcome.done).toBe('no-answer')
    const asked = t.asked()
    await t.clock.advanceAsync(10_000, 100)
    expect(t.asked()).toBe(asked)
  })
})

describe('the check before a question is sent', () => {
  async function run(states: AiriState[]) {
    const clock = new ManualClock()
    const channel = new FakeChannel(clock, TOKEN)
    channel.onAccepted = (socket, question) => {
      clock.setTimeout(() => channel.answer(socket, { text: '在。', parentId: question.id, echo: question.text, complete: true }), 1000)
    }
    const queue = [...states]
    const outcome: { done?: string, at?: number } = {}
    void runAsk(QUESTION, {
      clock,
      resolveToken: async () => ({ token: TOKEN, source: 'config' }),
      lock: { fs: new MemoryLockFs(), path: '/support/ask.lock', pid: 1, isAlive: () => true },
      channel: { createSocket: channel.createSocket, makeId: counterIds() },
      airiState: async () => queue.shift() ?? 'answering',
    }).then(
      result => Object.assign(outcome, { done: result.text, at: clock.now() }),
      (error: { code: string }) => Object.assign(outcome, { done: error.code, at: clock.now() }),
    )
    await clock.advanceAsync(10_000, 100)
    return { channel, outcome }
  }

  it.each(['no-model', 'no-session'] as const)('does not send the question with %s, and says so within seconds', async (state) => {
    const t = await run([state, state])
    expect(t.outcome.done).toBe(state)
    expect(t.outcome.at).toBeLessThanOrEqual(BLOCKED_RECHECK_MS + 100)
    expect(t.channel.sockets).toHaveLength(0)
  })

  it('sends the question when the second look is no longer blocked', async () => {
    const t = await run(['no-session', 'idle'])
    expect(t.outcome.done).toBe('在。')
    expect(t.channel.accepted).toHaveLength(1)
  })

  it('sends the question when the state is not known', async () => {
    const t = await run(['unknown'])
    expect(t.outcome.done).toBe('在。')
  })
})
