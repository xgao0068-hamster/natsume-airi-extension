import { describe, expect, it, vi } from 'vitest'

import { stageOutboundChannel } from '../../shared/messages'
import { dragMessage, StagePointer } from './pointer'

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

describe('the stage pointer', () => {
  const point = (screenX: number, timeStamp: number) => ({ screenX, screenY: 80, timeStamp })

  it('opens chat on two body taps without starting the collar glide on either tap', () => {
    const send = vi.fn()
    const pointer = new StagePointer(send)
    pointer.down(point(100, 0), true)
    pointer.up(point(101, 45), false)
    expect(send).not.toHaveBeenCalled()
    pointer.down(point(101, 95), true)
    pointer.up(point(99, 145), true)
    expect(send.mock.calls).toEqual([[{ v: 1, type: 'chat.open' }]])
  })

  it('does not use an off-body press or a throw as the first tap', () => {
    const send = vi.fn()
    const pointer = new StagePointer(send)
    pointer.down(point(100, 0), false)
    pointer.up(point(100, 45), false)
    pointer.down(point(100, 95), true)
    pointer.move(point(110, 110))
    pointer.up(point(130, 145), true)
    pointer.down(point(130, 200), true)
    pointer.up(point(130, 245), true)
    expect(send.mock.calls.map(([message]) => message.phase)).toEqual(['start', 'move', 'end'])
  })

  it('grabs on a stationary hold and releases at the actual end point', () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn()
      const pointer = new StagePointer(send)
      pointer.down(point(100, 0), true)
      vi.advanceTimersByTime(120)
      expect(send).toHaveBeenCalledWith(dragMessage('start', point(100, 0)))
      pointer.up(point(100, 300), true)
      expect(send).toHaveBeenLastCalledWith(dragMessage('end', point(100, 300)))
      expect(send.mock.calls.some(([message]) => message.type === 'chat.open')).toBe(false)
    }
    finally {
      vi.useRealTimers()
    }
  })
})
