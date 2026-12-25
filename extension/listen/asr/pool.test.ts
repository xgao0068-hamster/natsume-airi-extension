import { describe, expect, it } from 'vitest'

import { FakeTime } from '../../watch/test-support'
import { createPool } from './pool'
import { fakeEngine, settle } from './test-support'

describe('the engine pool', () => {
  it('unloads an engine that is idle for the set time', async () => {
    const time = new FakeTime()
    const pool = createPool({ time, idleSeconds: 300 })
    const engine = fakeEngine('whisper')
    await pool.use(engine, () => engine.recognize('a.wav'))
    time.advance(299)
    expect(engine.loaded).toBe(true)
    time.advance(1)
    expect(engine.loaded).toBe(false)
    expect(time.pending).toBe(0)
  })

  it('counts the time from the last use', async () => {
    const time = new FakeTime()
    const pool = createPool({ time, idleSeconds: 300 })
    const engine = fakeEngine('whisper')
    await pool.warm(engine)
    time.advance(200)
    await pool.use(engine, () => engine.recognize('a.wav'))
    time.advance(200)
    expect(engine.loaded).toBe(true)
  })

  it('unloads the least recently used engine before one loads over the budget', async () => {
    const pool = createPool({ time: new FakeTime(), budgetMib: 130 })
    const first = fakeEngine('sensevoice', 60)
    const second = fakeEngine('whisper', 60)
    const third = fakeEngine('whisper', 60)
    await pool.warm(first)
    await pool.warm(second)
    await pool.use(first, async () => {})
    await pool.warm(third)
    expect([first.loaded, second.loaded, third.loaded]).toEqual([true, false, true])
  })

  it('does not unload an engine while it works', async () => {
    const pool = createPool({ time: new FakeTime(), budgetMib: 100 })
    const busy = fakeEngine('whisper', 90)
    const other = fakeEngine('sensevoice', 90)
    let finish = (): void => {}
    const work = pool.use(busy, async () => {
      await busy.warm()
      await new Promise<void>((resolve) => { finish = resolve })
    })
    await settle()
    await pool.warm(other)
    expect(busy.loaded).toBe(true)
    finish()
    await work
  })
})
