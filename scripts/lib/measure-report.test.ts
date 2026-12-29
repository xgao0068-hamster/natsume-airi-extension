import type { StageStats } from '../../extension/shared/messages'
import type { Result, Section } from './measure-report'

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { actionReport } from './action-frames'
import { cpuShares, parsePs } from './cpu-sample'
import {
  BREATHING,
  classify,
  compareLines,
  frameFacts,
  gateFailures,
  GPU,
  HER,
  parseFootprint,
  parsePower,
  parseResult,
  parseTable,
  refusal,
  remindersOf,
  rowsOf,
  totalOf,
} from './measure-report'

const sample = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const APP = 'AIRI.app/Contents/'

function rows() {
  const named = new Map([[104, 'natsume-body']])
  return rowsOf({
    before: parsePs(sample('ps-before.txt')),
    after: parsePs(sample('ps-after.txt')),
    wallMs: 30_000,
    table: parseTable(sample('ps-table.txt')),
    footprints: new Map([[101, parseFootprint(sample('footprint-gpu.txt'))!]]),
    nameOf: (pid, comm, command) => classify(pid, comm, command, { app: APP, her: 102, named }),
  })
}

describe('which process is what (PRO-1470)', () => {
  it('counts her processes, her helpers, and the daemons of the system, each under its name', () => {
    expect(rows().map(row => [row.name, row.cpu, row.memoryMb])).toEqual([
      [HER, 20, 400],
      ['WindowServer', 15, 1000],
      [GPU, 10, 512],
      ['AIRI 后台进程 natsume-body', 3, 50],
      ['AIRI 主进程', 2, 200],
      ['replayd', 2, 60],
      ['AIRI 其他渲染进程', 1, 100],
      ['AIRI 其他辅助进程', 1, 30],
      ['coreaudiod', 1, 20],
      ['natsume-sense', 0.5, 10],
      ['AIRI 后台进程（没报名字）', 0, 40],
    ])
    // Neither Hammerspoon nor the browser is counted.
    expect(totalOf(rows())).toEqual({ cpu: 55.5, memoryMb: 2422 })
  })

  it('takes the footprint for the graphics process and says which kind each number is', () => {
    expect(rows().find(row => row.name === GPU)?.memoryFrom).toBe('footprint')
    expect(rows().find(row => row.name === HER)?.memoryFrom).toBe('rss')
  })

  it('reminds of Hammerspoon and of another program that uses the graphics card', () => {
    const shares = cpuShares(parsePs(sample('ps-before.txt')), parsePs(sample('ps-after.txt')), 30_000)
    expect(remindersOf({ shares, table: parseTable(sample('ps-table.txt')), app: APP })).toEqual([
      'Hammerspoon 还在跑，旧插件会占处理器和显卡。',
      '这些程序也在用显卡：Google Chrome。',
    ])
    expect(remindersOf({ shares: [], table: new Map(), app: APP })).toEqual([])
  })
})

describe('reading the machine (PRO-1470)', () => {
  it('reads a footprint in each unit, and nothing from another text', () => {
    expect(parseFootprint(sample('footprint-gpu.txt'))).toBe(512)
    expect(parseFootprint('x [1]: 64-bit    Footprint: 1.5 GB (16384 bytes per page)')).toBe(1536)
    expect(parseFootprint('    phys_footprint: 2048 KB')).toBe(2)
    expect(parseFootprint('footprint: unable to find process')).toBeUndefined()
  })

  it('reads the source of power', () => {
    expect(parsePower('Now drawing from \'AC Power\'\n -InternalBattery-0')).toBe('AC Power')
    expect(parsePower('')).toBeNull()
  })

  it('takes the frames a second and the time of a frame from the account', () => {
    const stats = {
      seconds: 10,
      tier: 'full',
      paces: [{ name: 'rest', ms: 8000, frames: 240, entered: 0 }, { name: 'moving', ms: 2000, frames: 120, entered: 1 }],
      parts: [{ name: 'frame', calls: 360, ms: 900 }],
    } as unknown as StageStats
    expect(frameFacts(stats)).toEqual({ tier: 'full', fps: 36, frameMs: 2.5 })
    expect(frameFacts(undefined)).toEqual({ tier: null, fps: null, frameMs: null })
  })
})

interface Given { fps?: number | null, frameMs?: number | null, gpu?: number | null, meta?: Partial<Result['meta']> }

function result({ fps = 30, frameMs = 2, gpu = 512, meta = {} }: Given = {}): Result {
  const section: Section = {
    name: BREATHING,
    tier: 'full',
    fps,
    frameMs,
    processes: gpu === null ? [] : [{ name: GPU, count: 1, cpu: 10, memoryMb: gpu, memoryFrom: 'footprint' }],
  }
  return {
    version: 1,
    tool: 'measure:cpu',
    meta: { machine: 'Mac15,3', label: null, hertz: 120, power: 'AC Power', commit: 'abc', time: '2026-12-26T00:00:00.000Z', seconds: 30, scale: null, ...meta },
    sections: [section],
  }
}

describe('the gates and the comparison (PRO-1470)', () => {
  it('passes at the limits', () => {
    expect(gateFailures(result({ fps: 29 }))).toEqual([])
    expect(gateFailures(result({ frameMs: 2.3, gpu: 115 }), result({ frameMs: 2, gpu: 100 }))).toEqual([])
  })

  it('names each item that is over its limit', () => {
    expect(gateFailures(result({ fps: 28.9 }))).toEqual([`${BREATHING}：每秒 28.9 帧，少于 29 帧（档位 full）。`])
    expect(gateFailures(result({ frameMs: 2.31, gpu: 589 }), result())).toEqual([
      `${BREATHING}：每帧毫秒数 2.31 ms，超过上次 2 ms 的 1.15 倍。`,
      `${BREATHING}：显卡进程内存 589 MB，超过上次 512 MB 的 1.15 倍。`,
    ])
  })

  it('fails on a number that is missing', () => {
    expect(gateFailures(result({ fps: null }))).toEqual([`${BREATHING}：没量到帧数。`])
    expect(gateFailures(result({ frameMs: null, gpu: null }), result())).toEqual([
      `${BREATHING}：每帧毫秒数没法比（这次没量到）。`,
      `${BREATHING}：显卡进程内存没法比（这次没量到）。`,
    ])
  })

  it('refuses another machine, another refresh rate, or an unknown one', () => {
    expect(refusal(result(), result())).toBeUndefined()
    expect(refusal(result(), result({ meta: { machine: 'Mac14,7' } }))).toContain('机器不同')
    expect(refusal(result(), result({ meta: { label: 'b' } }))).toContain('机器不同')
    expect(refusal(result(), result({ meta: { hertz: 60 } }))).toContain('刷新率不同')
    expect(refusal(result({ meta: { hertz: null } }), result({ meta: { hertz: null } }))).toContain('没有记到刷新率')
    expect(refusal(result(), { ...result(), tool: 'measure:stage' })).toContain('measure:stage')
  })

  it('takes two readings of one display for the same rate', () => {
    const at = (hertz: number): Result => result({ meta: { hertz } })
    expect(refusal(at(144.9), at(142.9))).toBeUndefined()
    expect(refusal(at(59.9), at(60.2))).toBeUndefined()
    expect(refusal(at(60), at(75))).toContain('刷新率不同')
    expect(refusal(at(120.5), at(144.9))).toContain('刷新率不同')
  })

  it('asks of a display no more frames than it can give', () => {
    const at = (hertz: number | null, fps: number): string[] => gateFailures(result({ fps, meta: { hertz } }))
    expect(at(144, 28.8)).toEqual([])
    expect(at(144, 27)).toEqual([`${BREATHING}：每秒 27 帧，少于 27.94 帧（档位 full）。`])
    expect(at(60, 28.9)).toHaveLength(1)
    expect(at(120, 28.9)).toHaveLength(1)
    expect(at(null, 28.9)).toHaveLength(1)
    // On the battery she breathes at 20 frames.
    expect(at(144, 20)).toHaveLength(1)
  })

  it('says how much each item changed', () => {
    const lines = compareLines(result(), result({ fps: 31, gpu: 640, meta: { power: 'Battery Power' } }))
    expect(lines).toContain('  每秒帧数：30 → 31（+1，+3.3%）')
    expect(lines).toContain(`  ${GPU} 内存：512 MB → 640 MB（+128 MB，+25%）`)
    expect(lines).toContain('  注意：power 不同（AC Power 和 Battery Power），数字不完全可比。')
  })

  it('reads a saved result, and no other file', () => {
    expect(parseResult(JSON.stringify(result()))).toEqual(result())
    expect(() => parseResult('{"version":2}')).toThrow('不是')
    expect(() => parseResult('null')).toThrow('不是')
  })
})

it('keeps legacy stage comparisons and gates independent of optional action timings', () => {
  const old: Result = { ...result(), tool: 'measure:stage' }
  const now = { ...old, actions: actionReport([0, 150].map(end => ({
    action: '接住', end, renderMs: 1, pace: 'fast', budgetMs: 16,
  }))) }
  expect(parseResult(JSON.stringify(now))).toEqual(now)
  expect(compareLines(now, now).join('\n')).toContain('最长间隔对应动作：接住 → 接住')
  expect(parseResult(JSON.stringify(old))).toEqual(old)
  expect(gateFailures(now, old)).toEqual([])
  expect(gateFailures(old, now)).toEqual([])
  expect(compareLines(old, now).join('\n')).toContain('上次没有固定动作记录')
})
