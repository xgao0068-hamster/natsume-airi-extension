import type { LaunchPorts } from './airi-launch'
import type { ControlTransport } from './control'

import { describe, expect, it } from 'vitest'

import { callForAsk, LAUNCH_LIMITS, launchAiri, sendCalling } from './airi-launch'
import { showBlocked, showCommand } from './control'
import { ControlError } from './errors'
import { ManualClock } from './test-support'

const OK = '{"v":1,"ok":true}'

/** AIRI that does not run, and comes up `upAfterMs` after it is opened. */
function airi(options: { running?: boolean, upAfterMs?: number, replies?: string[], openFails?: boolean } = {}) {
  const clock = new ManualClock()
  const opened: number[] = []
  const sent: string[] = []
  const replies = [...options.replies ?? []]
  const up = (): boolean => options.running === true
    || (opened.length > 0 && clock.now() - opened[0]! >= (options.upAfterMs ?? 0))
  const ports: LaunchPorts = {
    clock,
    open: async () => {
      if (options.openFails)
        throw new Error('no such application')
      opened.push(clock.now())
    },
    running: async () => options.running === true,
    ready: async () => up(),
  }
  const transport: ControlTransport = async (line) => {
    if (!up())
      throw new ControlError('not-running')
    sent.push(line)
    return replies.shift() ?? OK
  }
  return { clock, ports, transport, opened, sent }
}

describe('a command that calls her while AIRI does not run', () => {
  it('opens AIRI, waits for the socket, and sends the command once', async () => {
    const app = airi({ upAfterMs: 3000 })
    const done = sendCalling(showCommand(), app.transport, app.ports)
    await app.clock.advanceAsync(5000, LAUNCH_LIMITS.pollMs)
    await expect(done).resolves.toBe(OK)
    expect(app.opened).toHaveLength(1)
    expect(app.sent).toHaveLength(1)
  })

  it('sends again only while her window is still to come', async () => {
    const app = airi({ replies: ['{"v":1,"ok":false,"reason":"not-ready"}'] })
    const done = sendCalling(showCommand(), app.transport, app.ports)
    await app.clock.advanceAsync(2000, LAUNCH_LIMITS.pollMs)
    await expect(done).resolves.toBe(OK)
    expect(app.sent).toHaveLength(2)
  })

  it('gives the first error after the time limit', async () => {
    const app = airi({ upAfterMs: LAUNCH_LIMITS.waitMs * 2 })
    const done = expect(sendCalling(showCommand(), app.transport, app.ports)).rejects.toMatchObject({ code: 'not-running' })
    await app.clock.advanceAsync(LAUNCH_LIMITS.waitMs + 1000, LAUNCH_LIMITS.pollMs)
    await done
    expect(app.sent).toEqual([])
  })

  it('opens nothing when AIRI runs and only the extension does not answer', async () => {
    const app = airi({ running: true })
    const stopped: ControlTransport = async () => {
      throw new ControlError('not-running')
    }
    await expect(sendCalling(showCommand(), stopped, app.ports)).rejects.toMatchObject({ code: 'not-running' })
    expect(app.opened).toEqual([])
    expect(await launchAiri(app.ports)).toBeUndefined()
  })

  it('gives the first error when AIRI does not open', async () => {
    const app = airi({ openFails: true })
    await expect(sendCalling(showCommand(), app.transport, app.ports)).rejects.toMatchObject({ code: 'not-running' })
  })
})

describe('the answer of a show', () => {
  it('names what still hides her', () => {
    expect(showBlocked('{"v":1,"ok":true,"blocked":"dnd"}')).toBe('dnd')
    expect(showBlocked('{"v":1,"ok":true,"blocked":"meeting"}')).toBe('meeting')
    expect(showBlocked(OK)).toBeUndefined()
  })
})

describe('before a question (PRO-1600)', () => {
  function ports(options: { running?: boolean, listening?: boolean, stopped?: boolean, opens?: boolean }) {
    const clock = new ManualClock()
    const calls: string[] = []
    let listening = options.listening ?? false
    let running = options.running ?? false
    return {
      clock,
      calls,
      ports: {
        clock,
        open: async () => {
          calls.push('open')
          if (options.opens === false)
            throw new Error('no app')
          running = true
          listening = !options.stopped
        },
        running: async () => running,
        ready: async () => listening || options.stopped === true,
        listening: async () => listening,
        wake: async () => {
          calls.push('wake')
          if (!options.stopped)
            throw new Error('no wake socket')
          listening = true
        },
      },
    }
  }

  it('does nothing when she listens', async () => {
    const t = ports({ running: true, listening: true })
    expect(await callForAsk(t.ports)).toBe(false)
    expect(t.calls).toEqual([])
  })

  it('opens AIRI when it does not run, and says so', async () => {
    const t = ports({})
    const result = callForAsk(t.ports)
    await t.clock.advanceAsync(1000, 100)
    expect(await result).toBe(true)
    expect(t.calls).toEqual(['open'])
  })

  it('starts her again when she stopped by herself', async () => {
    const t = ports({ running: true, stopped: true })
    const result = callForAsk(t.ports)
    await t.clock.advanceAsync(1000, 100)
    expect(await result).toBe(false)
    expect(t.calls).toEqual(['wake'])
  })

  it('opens nothing and does not fail when AIRI runs without the extension', async () => {
    const t = ports({ running: true })
    expect(await callForAsk(t.ports)).toBe(false)
    expect(t.calls).toEqual(['wake'])
    expect(t.clock.pendingTimers).toBe(0)
  })

  it('does not fail when AIRI does not open', async () => {
    const t = ports({ opens: false })
    expect(await callForAsk(t.ports)).toBe(false)
    expect(t.calls).toEqual(['open', 'wake'])
  })
})
