import type { BodyInbound, BodyOutbound } from '../shared'
import type { ChildEvents, SpawnChild } from './supervisor'

import { describe, expect, it } from 'vitest'

import { FakeClock, MemoryLogger } from './test-support'
import { BodySupervisor } from './supervisor'

const heartbeat = (seq = 0) => ({ v: 1, type: 'body.heartbeat', seq })
const frame = (seq: number) => ({ v: 1, type: 'body.frame', seq, x: 10, y: 20, standingOn: { kind: 'air' }, events: [] })

interface FakeChild {
  events: ChildEvents
  sent: BodyInbound[]
  killed: boolean
}

function setup(options: { spawnThrows?: boolean } = {}) {
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  const children: FakeChild[] = []
  const frames: Array<Extract<BodyOutbound, { type: 'body.frame' }>> = []
  const hints: Array<Extract<BodyOutbound, { type: 'body.hint' }>> = []
  const counts = { restarted: 0, disabled: 0 }
  const spawn: SpawnChild = (events) => {
    if (options.spawnThrows)
      throw new Error('no process')
    const child: FakeChild = { events, sent: [], killed: false }
    children.push(child)
    return {
      send: (message) => {
        child.sent.push(message)
      },
      kill: () => {
        child.killed = true
      },
    }
  }
  const supervisor = new BodySupervisor({
    spawn,
    clock,
    logger,
    onFrame: next => frames.push(next),
    onHint: next => hints.push(next),
    onRestarted: () => {
      counts.restarted += 1
    },
    onDisabled: () => {
      counts.disabled += 1
    },
  })
  const last = () => children[children.length - 1] as FakeChild
  /** Lets the current child send a heartbeat every 250 ms for some time. */
  const beat = (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 250) {
      last().events.onMessage(heartbeat())
      clock.advance(250)
    }
  }
  return { clock, logger, children, frames, hints, counts, supervisor, last, beat }
}

describe('body supervisor', () => {
  it('passes the line of the seat on, and a line is not a frame: it has no number and does not move the order of the frames', () => {
    const t = setup()
    t.supervisor.start()
    t.last().events.onMessage(frame(5))
    t.last().events.onMessage({ v: 1, type: 'body.hint', state: 'sure', x1: 1, x2: 2, y: 3 })
    t.last().events.onMessage({ v: 1, type: 'body.hint', state: 'off' })
    t.last().events.onMessage(frame(6))
    expect(t.hints).toEqual([{ v: 1, type: 'body.hint', state: 'sure', x1: 1, x2: 2, y: 3 }, { v: 1, type: 'body.hint', state: 'off' }])
    expect(t.frames.map(next => next.seq)).toEqual([5, 6])
    // A line is a sign of life like any message, so it keeps the watchdog quiet.
    expect(t.supervisor.state).toBe('running')
  })

  it('keeps one child while it sends heartbeats', () => {
    const t = setup()
    t.supervisor.start()
    t.beat(5000)
    expect(t.children).toHaveLength(1)
    expect(t.supervisor.state).toBe('running')
    expect(t.last().killed).toBe(false)
  })

  it('restarts the child when it sends nothing for one second', () => {
    const t = setup()
    t.supervisor.start()
    t.last().events.onMessage(heartbeat())
    t.clock.advance(999)
    expect(t.supervisor.state).toBe('running')
    t.clock.advance(1)
    expect(t.supervisor.state).toBe('restarting')
    expect(t.children[0]?.killed).toBe(true)
    expect(t.children).toHaveLength(1)
    t.clock.advance(200)
    expect(t.children).toHaveLength(2)
    expect(t.counts.restarted).toBe(1)
    expect(t.logger.text).toContain('body-heartbeat-missed timeoutMs=1000')
  })

  it('gives a child that has not spoken yet 3 seconds to start', () => {
    const t = setup()
    t.supervisor.start()
    t.clock.advance(2999)
    expect(t.supervisor.state).toBe('starting')
    t.clock.advance(1)
    expect(t.supervisor.state).toBe('restarting')
  })

  it('restarts the child when it exits', () => {
    const t = setup()
    t.supervisor.start()
    t.last().events.onMessage(heartbeat())
    t.last().events.onExit('1')
    expect(t.supervisor.state).toBe('restarting')
    t.clock.advance(200)
    expect(t.children).toHaveLength(2)
  })

  it('disables the child after three failures in a row, logs it, and does not start it again', () => {
    const t = setup()
    t.supervisor.start()
    for (let index = 0; index < 3; index += 1) {
      t.last().events.onExit('1')
      t.clock.advance(200)
    }
    expect(t.supervisor.state).toBe('disabled')
    expect(t.counts.disabled).toBe(1)
    expect(t.children).toHaveLength(3)
    t.clock.advance(60_000)
    expect(t.children).toHaveLength(3)
    expect(t.logger.text).toContain('body-disabled failures=3')
    expect(t.supervisor.send({ v: 1, type: 'body.stop' })).toBe(false)
  })

  it('counts a child that cannot be started as a failure', () => {
    const t = setup({ spawnThrows: true })
    t.supervisor.start()
    t.clock.advance(10_000)
    expect(t.supervisor.state).toBe('disabled')
    expect(t.counts.disabled).toBe(1)
    expect(t.counts.restarted).toBe(0)
  })

  it('clears the count when a child stays up for 10 seconds, so failures far apart do not add up', () => {
    const t = setup()
    t.supervisor.start()
    for (let index = 0; index < 2; index += 1) {
      t.last().events.onExit('1')
      t.clock.advance(200)
    }
    expect(t.supervisor.consecutiveFailures).toBe(2)
    t.beat(10_000)
    expect(t.supervisor.consecutiveFailures).toBe(0)
    for (let index = 0; index < 2; index += 1) {
      t.last().events.onExit('1')
      t.clock.advance(200)
    }
    expect(t.supervisor.state).not.toBe('disabled')
    expect(t.counts.disabled).toBe(0)
  })

  it('does not count the late exit of a child that was killed already', () => {
    const t = setup()
    t.supervisor.start()
    t.last().events.onMessage(heartbeat())
    const old = t.last()
    t.clock.advance(1000)
    expect(t.supervisor.consecutiveFailures).toBe(1)
    old.events.onExit('137')
    old.events.onMessage(heartbeat())
    expect(t.supervisor.consecutiveFailures).toBe(1)
    expect(t.supervisor.state).toBe('restarting')
  })

  it('passes a valid frame on, and drops one that is not newer than the last', () => {
    const t = setup()
    t.supervisor.start()
    t.last().events.onMessage(frame(1))
    t.last().events.onMessage(frame(1))
    t.last().events.onMessage(frame(0))
    t.last().events.onMessage(frame(2))
    expect(t.frames.map(item => item.seq)).toEqual([1, 2])
  })

  it('takes a frame with seq 0 again after a restart', () => {
    const t = setup()
    t.supervisor.start()
    t.last().events.onMessage(frame(5))
    t.last().events.onExit('1')
    t.clock.advance(200)
    t.last().events.onMessage(frame(0))
    expect(t.frames.map(item => item.seq)).toEqual([5, 0])
  })

  it('drops a message that fails the check, and does not log the value of a field', () => {
    const t = setup()
    t.supervisor.start()
    t.last().events.onMessage({ ...frame(1), title: 'PRIVATE-WINDOW-TITLE' })
    t.last().events.onMessage('PRIVATE-WINDOW-TITLE')
    expect(t.frames).toEqual([])
    expect(t.logger.text).toContain('body-message-rejected')
    expect(t.logger.text).not.toContain('PRIVATE-WINDOW-TITLE')
  })

  it('logs only the size of a fault text', () => {
    const t = setup()
    t.supervisor.start()
    t.last().events.onMessage({ v: 1, type: 'body.fault', message: 'PRIVATE-WINDOW-TITLE' })
    expect(t.logger.text).toContain('body-fault chars=20')
    expect(t.logger.text).not.toContain('PRIVATE-WINDOW-TITLE')
  })

  describe('a call', () => {
    const grab: BodyInbound = { v: 1, type: 'body.grab', x: 1, y: 2 }
    const isFrame = (message: BodyOutbound) => message.type === 'body.frame'

    it('sends the message and returns the answer', async () => {
      const t = setup()
      t.supervisor.start()
      const pending = t.supervisor.call(grab, isFrame)
      expect(t.last().sent).toEqual([grab])
      t.last().events.onMessage(heartbeat())
      t.last().events.onMessage(frame(1))
      const result = await pending
      expect(result).toMatchObject({ ok: true, value: { type: 'body.frame', seq: 1 } })
    })

    it('gives up after 500 ms and drops the frame', async () => {
      const t = setup()
      t.supervisor.start()
      const pending = t.supervisor.call(grab, isFrame)
      t.clock.advance(499)
      t.last().events.onMessage(heartbeat())
      t.clock.advance(1)
      expect(await pending).toEqual({ ok: false, reason: 'timeout' })
      expect(t.logger.text).toContain('body-call-timeout type=body.grab timeoutMs=500')
    })

    it('has given up for good: a frame that comes after the timeout answers nothing', async () => {
      const t = setup()
      t.supervisor.start()
      const pending = t.supervisor.call(grab, isFrame)
      t.clock.advance(500)
      expect(await pending).toEqual({ ok: false, reason: 'timeout' })
      t.last().events.onMessage(frame(1))
      // The frame is a normal frame for the layer. It is the caller that dropped its own wait.
      expect(t.frames).toHaveLength(1)
    })

    it('answers not-running when no child runs, and when the child fails first', async () => {
      const t = setup()
      expect(await t.supervisor.call(grab, isFrame)).toEqual({ ok: false, reason: 'not-running' })
      t.supervisor.start()
      const pending = t.supervisor.call(grab, isFrame)
      t.last().events.onExit('1')
      expect(await pending).toEqual({ ok: false, reason: 'not-running' })
    })
  })

  it('stops for good: no timer is left and no restart comes', () => {
    const t = setup()
    t.supervisor.start()
    t.last().events.onMessage(heartbeat())
    t.supervisor.stop()
    expect(t.last().killed).toBe(true)
    expect(t.clock.pending).toBe(0)
    t.clock.advance(60_000)
    expect(t.children).toHaveLength(1)
    expect(t.supervisor.state).toBe('stopped')
  })
})
