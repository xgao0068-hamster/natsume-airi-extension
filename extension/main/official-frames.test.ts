import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { countAnimationFrames } from './official-frames'

/** A page whose screen gives a frame each `everyMs`, or none at all. */
function page(everyMs: number | undefined) {
  const cancel = vi.fn((handle: ReturnType<typeof setTimeout>) => clearTimeout(handle))
  const request = vi.fn((callback: () => void) => everyMs === undefined ? 0 : setTimeout(callback, everyMs))
  vi.stubGlobal('requestAnimationFrame', request)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  return { request }
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('counting the frames of a page', () => {
  it('waits first, then counts, and asks for no frame after that', async () => {
    const { request } = page(10)
    const result = countAnimationFrames(1500, 500)
    await vi.advanceTimersByTimeAsync(1499)
    expect(request).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(501)
    expect(await result).toBeGreaterThanOrEqual(49)
    const asked = request.mock.calls.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(request.mock.calls.length).toBe(asked)
  })

  it('ends with zero when the page calls no frame', async () => {
    page(undefined)
    const result = countAnimationFrames(1500, 500)
    await vi.advanceTimersByTimeAsync(2000)
    expect(await result).toBe(0)
  })

  it('works from its source text alone, as the page gets it', async () => {
    page(undefined)
    const sent = new Function(`return (${countAnimationFrames.toString()})(1, 1)`) as () => Promise<number>
    const result = sent()
    await vi.advanceTimersByTimeAsync(2)
    expect(await result).toBe(0)
  })
})
