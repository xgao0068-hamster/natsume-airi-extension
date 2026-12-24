import type { StageFacts } from './stage-ledger'

import { describe, expect, it } from 'vitest'

import { stageOutboundChannel } from '../../shared/messages'
import { createLedger } from './stage-ledger'

const FACTS: StageFacts = { hertz: 60, tier: 'full', restFps: 30, movingFps: 60, width: 600, height: 1000, resolution: 2, models: 1, breeze: true, sheen: true, extras: true, game: false }

describe('the account of a few seconds of the stage (PRO-1275)', () => {
  it('gives each pace its time and its frames, and each reason its time and how often it came', () => {
    const ledger = createLedger({ atMs: 1000, pace: 'rest', reasons: [] })
    ledger.frame(1100, 'rest', [])
    ledger.frame(1200, 'moving', ['performance'])
    ledger.frame(1216, 'moving', ['performance', 'soft'])
    ledger.frame(1232, 'rest', [])
    const stats = ledger.finish(1300, FACTS)

    expect(stats.seconds).toBe(0.3)
    expect(stats.paces).toEqual([
      { name: 'rest', ms: 268, frames: 2, entered: 1 },
      { name: 'moving', ms: 32, frames: 2, entered: 1 },
    ])
    expect(stats.why).toEqual([
      { name: 'performance', ms: 32, rises: 1 },
      { name: 'soft', ms: 16, rises: 1 },
    ])
  })

  it('adds up the parts of frames and the messages by type', () => {
    const ledger = createLedger({ atMs: 0, pace: 'rest', reasons: [] })
    ledger.parts({ frame: { calls: 30, ms: 90 }, refresh: { calls: 31, ms: 0 } })
    ledger.parts({ frame: { calls: 3, ms: 10 } })
    ledger.message('gaze.set', 0.25)
    ledger.message('gaze.set', 0.25)
    ledger.message('action.play', 1)
    const stats = ledger.finish(1000, FACTS)

    expect(stats.parts).toEqual([{ name: 'frame', calls: 33, ms: 100 }, { name: 'refresh', calls: 31, ms: 0 }])
    expect(stats.messages).toEqual([{ name: 'gaze.set', count: 2, ms: 0.5 }, { name: 'action.play', count: 1, ms: 1 }])
  })

  it('gives how fast her body and face went, and the meshes that went over a pixel in a frame', () => {
    const ledger = createLedger({ atMs: 0, pace: 'rest', reasons: [] })
    for (let i = 0; i < 10; i += 1)
      ledger.speed({ body: { perSecond: i * 10, mesh: i < 8 ? 'ArtMeshHair' : 'ArtMeshSkirt' }, face: { perSecond: 0, mesh: undefined } })
    const stats = ledger.finish(1000, FACTS)

    expect(stats.speeds).toEqual([
      { name: 'body', frames: 10, median: 50, p90: 90, max: 90 },
      { name: 'face', frames: 10, median: 0, p90: 0, max: 0 },
    ])
    // Only the frames over 60 pixels a second name a mesh: 70 of the hair, 80 and 90 of the skirt.
    expect(stats.fastest).toEqual([{ name: 'ArtMeshSkirt', frames: 2, max: 90 }, { name: 'ArtMeshHair', frames: 1, max: 70 }])
  })

  it('names the five that jumped most often', () => {
    const ledger = createLedger({ atMs: 0, pace: 'rest', reasons: [] })
    for (const [times, name] of ['a', 'b', 'c', 'd', 'e', 'f'].entries()) {
      for (let i = 0; i <= times; i += 1)
        ledger.jump(name)
    }
    expect(ledger.finish(1000, FACTS).jumps).toEqual([{ name: 'f', count: 6 }, { name: 'e', count: 5 }, { name: 'd', count: 4 }, { name: 'c', count: 3 }, { name: 'b', count: 2 }])
  })

  it('is a message that the main layer takes', () => {
    const ledger = createLedger({ atMs: 0, pace: 'moving', reasons: ['walk'] })
    ledger.frame(16, 'moving', ['walk'])
    ledger.speed({ body: { perSecond: 300, mesh: 'ArtMeshBottomwearR_with_a_long_name_of_a_model' }, face: { perSecond: 0, mesh: undefined } })
    ledger.jump('m38_simulation_ParamSimpresetskirt_Y_2485c1ecda')
    const message = { v: 1, type: 'stats.report', stats: ledger.finish(10_000, FACTS) }
    expect(stageOutboundChannel.parse(JSON.stringify(message)).ok).toBe(true)
  })
})
