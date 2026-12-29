import { runInNewContext } from 'node:vm'

import { describe, expect, it } from 'vitest'

import { FRAME_EVENT, STATS_EVENT } from '../../extension/stage/src/frame-stats'
import { stageInboundChannel } from '../../extension/shared/messages'
import { actionLines, actionReport, type ActionFrame } from './action-frames'
import { ACTION_CODE, steps } from './action-steps'

function trace(spike: boolean): ActionFrame[] {
  let end = 0
  return Array.from({ length: 201 }, (_, index) => {
    // Both traces span 3200 ms. Even the 99th percentile hides this one pause.
    const gap = index === 101 ? 215 : 15
    if (index > 0)
      end += spike ? gap : 16
    return { action: index < 101 ? '转身' : '接住', end, renderMs: 2, pace: 'moving', budgetMs: 16 }
  })
}

describe('the optional action run (PRO-1516)', () => {
  it('locates one long interval at the same mean and separates it from drawing time', () => {
    const smooth = actionReport(trace(false))
    const paused = actionReport(trace(true))
    expect(smooth.overall.intervalMs).toEqual({ p95: 16, p99: 16, max: 16 })
    expect(paused.overall.intervalMs).toEqual({ p95: 15, p99: 15, max: 215 })
    expect(paused.overall.renderMs).toEqual({ p95: 2, p99: 2, max: 2 })
    expect(paused.overall.longest).toMatchObject({ action: '接住', renderMs: 2, budgetMs: 16 })
    expect(paused.actions.map(part => part.late)).toEqual([0, 1])
    expect(actionLines(paused).join('\n')).toContain('最长 215 ms（接住')
  })

  it('uses the budget set by the preceding frame, including rest on battery', () => {
    const frames = trace(false).slice(0, 4)
    Object.assign(frames[0]!, { pace: 'rest', budgetMs: 50 })
    Object.assign(frames[1]!, { end: 50 })
    Object.assign(frames[2]!, { end: 82, renderMs: 27 })
    Object.assign(frames[3]!, { end: 98 })
    const { overall } = actionReport(frames)
    expect(overall.late).toBe(1)
    expect(overall.longest).toMatchObject({ pace: 'rest', budgetMs: 50 })
    expect(overall.renderMs.max).toBe(27)
    expect(overall.worstDelay).toMatchObject({ intervalMs: 32, renderMs: 27, pace: 'moving' })
    expect(actionReport(frames.slice(0, 2)).overall.late).toBe(0)
    expect(() => actionReport([])).toThrow()
  })

  it('takes the nearest ranks, including the first interval after a change of action', () => {
    const frames = trace(false).slice(0, 101)
    for (const [i, frame] of frames.entries())
      frame.end = i * (i + 1) / 2
    expect(actionReport(frames).overall.intervalMs).toEqual({ p95: 95, p99: 99, max: 100 })
  })

  it('runs the page script, anchors on a real draw and turns off the meter', async () => {
    const page = new EventTarget()
    const modes: unknown[] = []
    const received: unknown[] = []
    let end = 0
    const draw = () => page.dispatchEvent(new CustomEvent(FRAME_EVENT, {
      detail: { end: end += 16, renderMs: 2, pace: 'moving', budgetMs: 16 },
    }))
    page.addEventListener(STATS_EVENT, (event) => {
      const mode = (event as CustomEvent).detail
      modes.push(mode)
      if (mode)
        queueMicrotask(draw)
    })
    page.addEventListener('message', event => received.push((event as MessageEvent).data))
    const frames: ActionFrame[] = await runInNewContext(ACTION_CODE, {
      addEventListener: page.addEventListener.bind(page),
      removeEventListener: page.removeEventListener.bind(page),
      dispatchEvent: page.dispatchEvent.bind(page),
      CustomEvent, MessageEvent, location: { origin: 'https://example.com' }, window: null,
      setTimeout: (done: () => void) => queueMicrotask(() => { draw(); done() }),
    })
    draw()
    expect(modes).toEqual(['frames', false])
    expect(received).toEqual(steps.flatMap(step => step.messages))
    expect(frames.map(frame => frame.action)).toEqual(['', ...steps.map(step => step.action)])
    expect(actionReport(frames).actions).toHaveLength(steps.length)
  })

  it('drives six turns, a catch and another throw to landing, sitting, standing and beat start and stop', () => {
    const messages = steps.flatMap(step => step.messages)
    for (const message of messages)
      expect(stageInboundChannel.encode(message).ok).toBe(true)
    expect(messages.filter(m => m.type === 'facing.set').map(m => m.degrees)).toEqual([-45, -90, 180, 90, 45, 0])
    const motion = messages.filter(m => m.type === 'motion.set')
    expect(motion.map(m => m.state).filter((state, i) => state !== motion[i - 1]?.state))
      .toEqual(['held', 'air', 'held', 'air', 'landing', 'standing', 'sitting', 'standing'])
    expect(motion.find(m => m.state === 'landing')?.impact?.kind).toBe('land')
    expect(messages.filter(m => m.type === 'groove.set').map(m => m.move)).toEqual(['step', 'none'])
    const beats = messages.filter(m => m.type === 'groove.beat')
    expect(beats[0]?.beat?.period).toBe(500)
    expect(beats.at(-1)?.beat).toBeUndefined()
  })
})
