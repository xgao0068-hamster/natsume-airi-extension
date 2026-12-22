import { describe, expect, it } from 'vitest'

import { createGuard, guardClock } from './guard'
import { FakeClock, MemoryLogger } from './test-support'

function setup() {
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  return { clock, logger, guard: createGuard({ clock, logger }) }
}

describe('guard', () => {
  it('stays quiet for a callback of 5 ms or less', () => {
    const { clock, logger, guard } = setup()
    guard('fast', () => clock.block(5))()
    expect(logger.lines).toEqual([])
  })

  it('logs one line for a callback over 5 ms, with its name and time only', () => {
    const { clock, logger, guard } = setup()
    guard('slow-one', () => clock.block(7.5))()
    expect(logger.lines).toEqual(['[natsume] slow-callback name=slow-one ms=7.5 budgetMs=5'])
  })

  it('adds the fields of `describe` to the line of a slow call, and reads them only then', () => {
    const { clock, logger, guard } = setup()
    let reads = 0
    const describeCall = () => {
      reads += 1
      return { type: 'drag.move' }
    }
    guard('stage-message', () => clock.block(2), describeCall)()
    expect(reads).toBe(0)
    guard('stage-message', () => clock.block(7.5), describeCall)()
    expect(logger.lines).toEqual(['[natsume] slow-callback name=stage-message type=drag.move ms=7.5 budgetMs=5'])
  })

  it('sums up a burst of slow calls of one name in one line per second', () => {
    const { clock, logger, guard } = setup()
    const slow = guard('burst', () => clock.block(9))
    slow()
    slow()
    slow()
    expect(logger.lines).toHaveLength(1)
    clock.advance(1000)
    slow()
    expect(logger.lines).toHaveLength(2)
    expect(logger.lines[1]).toContain('skipped=2')
  })

  it('does not throw into the caller, and logs the error class but not its message', () => {
    const { logger, guard } = setup()
    expect(() => guard('boom', () => {
      throw new TypeError('PRIVATE-CHAT-TEXT')
    })()).not.toThrow()
    expect(logger.text).toContain('callback-error name=boom error=TypeError')
    expect(logger.text).not.toContain('PRIVATE-CHAT-TEXT')
  })

  it('catches the rejection of an async callback', async () => {
    const { logger, guard } = setup()
    guard('async-boom', async () => {
      throw new RangeError('x')
    })()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(logger.text).toContain('callback-error name=async-boom error=RangeError')
  })
})

describe('guarded clock', () => {
  it('runs each timer callback in the guard, so a throw does not escape and a slow one is logged', () => {
    const { clock, logger, guard } = setup()
    const guarded = guardClock(clock, guard, 'watchdog')
    guarded.setTimeout(() => {
      throw new Error('PRIVATE-CHAT-TEXT')
    }, 10)
    guarded.setTimeout(() => clock.block(6), 20)
    expect(() => clock.advance(30)).not.toThrow()
    expect(logger.text).toContain('callback-error name=watchdog error=Error')
    expect(logger.text).toContain('slow-callback name=watchdog ms=6')
    expect(logger.text).not.toContain('PRIVATE-CHAT-TEXT')
  })

  it('clears a timer that it made', () => {
    const { clock, guard } = setup()
    const guarded = guardClock(clock, guard)
    const handle = guarded.setTimeout(() => {}, 10)
    expect(clock.pending).toBe(1)
    guarded.clearTimeout(handle)
    expect(clock.pending).toBe(0)
  })
})

