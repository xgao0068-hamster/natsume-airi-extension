import type { StageInbound } from '../../extension/shared/messages'

import { describe, expect, it } from 'vitest'

import { FakeClock } from '../../extension/main/test-support'
import { stageInboundChannel } from '../../extension/shared/messages'
import { BLINK_ACTIONS } from '../../extension/shared/performances'
import { startUsualTime, USUAL_MS } from './usual-time'

function run(): StageInbound[] {
  const clock = new FakeClock()
  const sent: StageInbound[] = []
  const end = startUsualTime({ clock, send: message => sent.push(message) })
  clock.advance(USUAL_MS)
  end()
  expect(clock.pending).toBe(0)
  return sent
}

describe('the usual time of `measure:stage` (PRO-1275)', () => {
  it('has a scene, blinks, a look after the pointer, and a turn to it and back', () => {
    const sent = run()
    const of = <T extends StageInbound['type']>(type: T) => sent.filter((message): message is Extract<StageInbound, { type: T }> => message.type === type)

    expect(of('expression.set').length).toBeGreaterThan(0)
    expect(of('action.play').some(message => BLINK_ACTIONS.includes(message.name))).toBe(true)
    expect(of('action.play').some(message => !BLINK_ACTIONS.includes(message.name))).toBe(true)
    expect(of('gaze.set').some(message => message.eyesOnly === true)).toBe(true)
    expect(of('gaze.set').some(message => message.eyesOnly !== true)).toBe(true)
    expect(of('facing.set').map(message => message.degrees)).toEqual([45, 0])
    for (const message of sent)
      expect(stageInboundChannel.encode(message).ok).toBe(true)
  })

  it('is the same in every run, so that two versions can be compared', () => {
    expect(run()).toEqual(run())
  })
})
