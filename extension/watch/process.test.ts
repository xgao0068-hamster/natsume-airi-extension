import { describe, expect, it, vi } from 'vitest'

import type { WatchOutbound } from './messages'
import type { WatchSystem } from './process'

import { LEGACY_PREFIX } from './state'
import { startWatch } from './process'
import { at, FakeTime, HS_FLAGS } from './test-support'

function world(options: { stored?: string, legacy?: Record<string, string> } = {}) {
  const sent: WatchOutbound[] = []
  let listener: (event: { data: unknown }) => void = () => {}
  const written: string[] = []
  const activation = { watching: false, activated: () => {} }
  const time = new FakeTime(at(8, 30))
  let batteryReads = 0
  const system: WatchSystem = {
    time,
    readStored: async () => {
      if (options.stored === undefined)
        throw new Error('no file')
      return options.stored
    },
    writeStored: async (text) => { written.push(text) },
    readLegacy: async (_domain, key) => options.legacy?.[key.slice(LEGACY_PREFIX.length)],
    readBattery: async () => {
      batteryReads += 1
      return undefined
    },
    watchActivation: (activated) => {
      activation.watching = true
      activation.activated = activated
      return () => activation.watching = false
    },
    online: () => true,
    probe: async () => true,
  }
  const running = startWatch({ postMessage: message => sent.push(message), on: (_event, on) => listener = on }, system)
  return { sent, written, activation, time, running, batteryReads: () => batteryReads, send: (data: unknown) => listener({ data }) }
}

describe('the watch process', () => {
  it('beats, and holds what comes before the kept days are read', async () => {
    vi.useFakeTimers()
    const w = world({ legacy: { greetDay: '2026-11-02' } })
    expect(w.sent).toEqual([{ v: 1, type: 'desk.heartbeat' }])
    w.send({ v: 1, type: 'desk.start', items: ['unlock', 'meal'] })
    await w.running.ready
    vi.advanceTimersByTime(1000)
    expect(w.sent).toContainEqual({ v: 1, type: 'desk.running', items: ['unlock', 'meal'] })
    expect(w.sent.filter(message => message.type === 'desk.heartbeat')).toHaveLength(2)
    w.send({ v: 1, type: 'desk.sync' })
    expect(w.sent).toContainEqual({ v: 1, type: 'desk.mark', key: 'greetDay', value: '2026-11-02' })
    expect(JSON.parse(w.written.at(-1)!)).toEqual({ state: { greetDay: '2026-11-02' }, config: {} })
    w.running.stop()
    vi.useRealTimers()
  })

  it('reads the battery and the applications only for the watchers that need them', async () => {
    const without = world()
    await without.running.ready
    without.send({ v: 1, type: 'desk.start', items: ['net'] })
    expect(without.batteryReads()).toBe(0)
    expect(without.activation.watching).toBe(false)
    without.running.stop()

    const all = world()
    await all.running.ready
    all.send({ v: 1, type: 'desk.start', items: ['sitting', 'battery'] })
    expect(all.batteryReads()).toBe(1)
    expect(all.activation.watching).toBe(true)
    all.send({ v: 1, type: 'desk.system', event: 'power' })
    expect(all.batteryReads()).toBe(2)
    all.running.stop()
    expect(all.activation.watching).toBe(false)
  })

  it('drops a message that is not of the channel', async () => {
    const w = world()
    await w.running.ready
    w.send({ v: 1, type: 'desk.start', items: ['SENTINEL'] })
    w.send({ v: 1, type: 'desk.hs', connected: true, ...HS_FLAGS, title: 'SENTINEL' })
    expect(w.sent.filter(message => message.type !== 'desk.heartbeat')).toEqual([])
    w.running.stop()
  })
})
