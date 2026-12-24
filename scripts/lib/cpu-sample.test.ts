import { describe, expect, it } from 'vitest'

import { cpuShares, parseCpuTime, parsePs, processKind } from './cpu-sample'

const APP = '/Applications/AIRI.app/Contents'

describe('the processor time of the processes (PRO-1275)', () => {
  it('reads the time of ps in all its shapes', () => {
    expect(parseCpuTime('0:01.50')).toBe(1500)
    expect(parseCpuTime('12:34.56')).toBeCloseTo(754_560, 6)
    expect(parseCpuTime('01:02:03')).toBe(3_723_000)
    expect(parseCpuTime('1-00:00:00')).toBe(86_400_000)
    expect(parseCpuTime('soon')).toBeUndefined()
  })

  it('tells the renderers from the graphics and the main process', () => {
    expect(processKind(`${APP}/Frameworks/AIRI Helper (Renderer).app/x --type=renderer --lang=zh-CN`)).toBe('renderer')
    expect(processKind(`${APP}/Frameworks/AIRI Helper (GPU).app/x --type=gpu-process`)).toBe('gpu')
    expect(processKind(`${APP}/Frameworks/AIRI Helper.app/x --type=utility`)).toBe('other')
    expect(processKind(`${APP}/MacOS/AIRI`)).toBe('main')
  })

  it('gives the share of one core between two looks', () => {
    const before = parsePs(`  11   0:10.00 ${APP}/x --type=renderer\n  12   0:01.00 ${APP}/y\n`)
    const after = parsePs(`  11   0:13.00 ${APP}/x --type=renderer\n  13   0:09.00 ${APP}/z\n`)
    // A process that came or went in the meantime has no share.
    expect(cpuShares(before, after, 30_000)).toEqual([{ pid: 11, cpuMs: 13_000, command: `${APP}/x --type=renderer`, share: 10 }])
  })
})
