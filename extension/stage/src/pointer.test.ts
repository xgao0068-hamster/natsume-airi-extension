import { describe, expect, it } from 'vitest'

import { stageOutboundChannel } from '../../shared/messages'
import { dragMessage } from './pointer'

describe('the drag message', () => {
  it('carries the screen point and the time of the event, and passes the check', () => {
    const message = dragMessage('move', { screenX: 120, screenY: 40, timeStamp: 8123.5 })
    expect(message).toEqual({ v: 1, type: 'drag', phase: 'move', x: 120, y: 40, t: 8123.5 })
    expect(stageOutboundChannel.encode(message).ok).toBe(true)
  })

  it('leaves out a time that the message cannot hold, so the drag still goes through', () => {
    for (const timeStamp of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      const message = dragMessage('end', { screenX: 1, screenY: 2, timeStamp })
      expect(message, `${timeStamp}`).not.toHaveProperty('t')
      expect(stageOutboundChannel.encode(message).ok, `${timeStamp}`).toBe(true)
    }
  })
})
