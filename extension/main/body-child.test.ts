import type { ChildEvents } from './supervisor'
import type { UtilityChild } from './body-child'

import { describe, expect, it, vi } from 'vitest'

import { utilityChildHandle } from './body-child'

function setup(pid?: number) {
  const listeners = new Map<string, (value?: unknown) => void>()
  const child = {
    pid,
    postMessage: vi.fn(),
    on: (event: string, listener: (value?: unknown) => void) => listeners.set(event, listener),
  }
  const events: ChildEvents = { onMessage: vi.fn(), onExit: vi.fn() }
  const kill = vi.fn<(pid: number) => void>()
  const handle = utilityChildHandle(child as unknown as UtilityChild, events, kill)
  return { child, events, kill, handle, fire: (event: string, value?: unknown) => listeners.get(event)?.(value) }
}

describe('the handle of the body process', () => {
  it('passes messages both ways, and the exit code as text', () => {
    const t = setup(4321)
    t.handle.send({ v: 1, type: 'body.stop' })
    expect(t.child.postMessage).toHaveBeenCalledWith({ v: 1, type: 'body.stop' })
    t.fire('message', 'hello')
    expect(t.events.onMessage).toHaveBeenCalledWith('hello')
    t.fire('exit', 9)
    expect(t.events.onExit).toHaveBeenCalledWith('9')
  })

  it('signals its own child, by its process id', () => {
    const t = setup(4321)
    t.handle.kill()
    expect(t.kill.mock.calls).toEqual([[4321]])
  })

  it('signals nothing without a usable process id', () => {
    for (const pid of [undefined, 0, -1, 1.5, Number.NaN]) {
      const t = setup(pid)
      t.handle.kill()
      expect(t.kill, String(pid)).not.toHaveBeenCalled()
    }
  })

  it('signals nothing after the child has exited, as its number may belong to another process then', () => {
    const t = setup(4321)
    t.fire('exit', 1)
    t.handle.kill()
    expect(t.kill).not.toHaveBeenCalled()
  })

  it('ends a child that was killed before it was there, as soon as it is there', () => {
    const t = setup()
    t.handle.kill()
    expect(t.kill).not.toHaveBeenCalled()
    t.child.pid = 4321
    t.fire('spawn')
    expect(t.kill.mock.calls).toEqual([[4321]])
  })

  it('does not signal a child that was not asked to end', () => {
    const t = setup(4321)
    t.fire('spawn')
    expect(t.kill).not.toHaveBeenCalled()
  })

  it('takes a signal that fails for a child that is gone', () => {
    const t = setup(4321)
    t.kill.mockImplementation(() => {
      throw new Error('ESRCH')
    })
    expect(() => t.handle.kill()).not.toThrow()
  })
})
