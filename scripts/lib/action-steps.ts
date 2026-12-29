import type { StageInbound } from '../../extension/shared/messages'

import { FRAME_EVENT, STATS_EVENT } from '../../extension/stage/src/frame-stats'

interface Step {
  action: string
  ms: number
  messages: StageInbound[]
}

const turn = (action: string, degrees: number): Step =>
  ({ action, ms: 800, messages: [{ v: 1, type: 'facing.set', degrees }] })

const motion = (action: string, ms: number, body: Omit<Extract<StageInbound, { type: 'motion.set' }>, 'v' | 'type'>): Step =>
  ({ action, ms, messages: [{ v: 1, type: 'motion.set', ...body }] })

// The same six views as the preview. Throw once to catch, and again through the apex to the ground.
export const steps: Step[] = [
  turn('左斜', -45), turn('左侧', -90), turn('背面', 180), turn('右侧', 90), turn('右斜', 45), turn('正面', 0),
  motion('拎起', 1000, { state: 'held', vx: 100 }),
  motion('抛起', 450, { state: 'air', vx: 700, vy: -1300, eta: 1 }),
  motion('接住', 700, { state: 'held' }),
  motion('再抛', 400, { state: 'air', vx: 300, vy: -1200, eta: 1 }),
  motion('顶点', 200, { state: 'air', vx: 300, vy: 0, eta: 0.6 }),
  motion('下落', 400, { state: 'air', vx: 300, vy: 700, eta: 0.4 }),
  motion('落地', 500, { state: 'landing', impact: { kind: 'land', vx: 300, vy: 1200 } }),
  motion('站稳', 700, { state: 'standing' }),
  motion('坐下', 1200, { state: 'sitting' }),
  motion('站起', 1200, { state: 'standing' }),
  {
    action: '跟拍', ms: 2500, messages: [
      { v: 1, type: 'groove.set', energy: 'lively', move: 'step', level: 0.8, relax: 0.5 },
      { v: 1, type: 'groove.beat', beat: { in: 500, period: 500, accent: 0.2, size: 1 } },
    ],
  },
  {
    action: '停拍', ms: 1500, messages: [
      { v: 1, type: 'groove.beat' },
      { v: 1, type: 'groove.set', move: 'none', level: 0, relax: 0 },
    ],
  },
]

export const ACTION_MS = steps.reduce((total, step) => total + step.ms, 0)

// Run in the renderer. Label the frame by the actual dispatch, never by the planned time:
// a blocked renderer may not have received the next action yet. No extra animation clock.
export const ACTION_CODE = `(async () => {
  const frames = []
  let action = ''
  const take = event => frames.push({ action, ...event.detail })
  const meter = detail => dispatchEvent(new CustomEvent('${STATS_EVENT}', { detail }))
  addEventListener('${FRAME_EVENT}', take)
  try {
    meter('frames')
    await new Promise(resolve => addEventListener('${FRAME_EVENT}', () => resolve(), { once: true }))
    for (const step of ${JSON.stringify(steps)}) {
      action = step.action
      for (const data of step.messages)
        dispatchEvent(new MessageEvent('message', { data, origin: location.origin, source: window }))
      await Promise.all([
        new Promise(resolve => setTimeout(resolve, step.ms)),
        new Promise(resolve => addEventListener('${FRAME_EVENT}', () => resolve(), { once: true })),
      ])
    }
    return frames
  }
  finally {
    removeEventListener('${FRAME_EVENT}', take)
    meter(false)
  }
})()`
