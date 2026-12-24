import type { StageStats } from '../../extension/shared/messages'

import { describe, expect, it } from 'vitest'

import { stageStatsLines } from './stage-stats-text'

const STATS: StageStats = {
  seconds: 10,
  hertz: 60,
  tier: 'full',
  restFps: 30,
  movingFps: 60,
  width: 600,
  height: 1000,
  resolution: 2,
  models: 1,
  breeze: true,
  sheen: false,
  extras: true,
  game: false,
  paces: [{ name: 'rest', ms: 9000, frames: 270, entered: 2 }, { name: 'moving', ms: 1000, frames: 60, entered: 2 }],
  why: [{ name: 'performance', ms: 1000, rises: 2 }],
  parts: [
    { name: 'frame', calls: 330, ms: 1000 },
    { name: 'render', calls: 330, ms: 700 },
    { name: 'gl', calls: 330, ms: 300 },
    { name: 'hit', calls: 25, ms: 100 },
    { name: 'woken', calls: 20, ms: 0 },
  ],
  messages: [{ name: 'gaze.set', count: 40, ms: 5 }],
}

describe('the account of the stage in words (PRO-1275)', () => {
  it('gives the shares of the time and of a core, and what of a frame is in no part', () => {
    const text = stageStatsLines(STATS).join('\n')
    expect(text).toContain('每秒画 33.0 帧')
    expect(text).toContain('rest：90.0%，30.0 帧，2 次')
    expect(text).toContain('performance：10.0%，2 次')
    expect(text).toContain('render：7.00%，33.0 次，2.12 ms')
    // `gl` lies inside `render`, and is not taken off a second time.
    expect(text).toContain('frame 里没分到项的：2.00%')
    expect(text).toContain('只计次（每秒）：woken 2.0')
    expect(text).toContain('gaze.set：40 条，每秒 4.0，0.05%')
  })

  it('gives how fast she went, the fastest meshes, and what jumped, when the stage says it', () => {
    const text = stageStatsLines({
      ...STATS,
      speeds: [{ name: 'body', frames: 330, median: 12, p90: 45, max: 300 }],
      fastest: [{ name: 'ArtMeshBackHair', frames: 7, max: 300 }],
      jumps: [{ name: 'ParamEyeBallX', count: 120 }],
    }).join('\n')
    expect(text).toContain('body：12、45、300（330 帧）')
    expect(text).toContain('ArtMeshBackHair：7 帧，300')
    expect(text).toContain('ParamEyeBallX：12.0')
  })

  it('gives the waits after a sleep apart from the work', () => {
    const text = stageStatsLines({ ...STATS, parts: [...STATS.parts, { name: 'timerLate', calls: 100, ms: 50 }, { name: 'refreshWait', calls: 100, ms: 900 }] }).join('\n')
    expect(text).toContain('睡后的耽搁（每秒次数、平均毫秒）：timerLate 10.0 次 0.50 ms，refreshWait 10.0 次 9.00 ms')
    expect(text).not.toContain('refreshWait：')
  })

  it('says so when nothing moved and nothing came', () => {
    const text = stageStatsLines({ ...STATS, why: [], messages: [] }).join('\n')
    expect(text).toContain('一直是休息档')
    expect(text).toContain('  没有')
  })
})
