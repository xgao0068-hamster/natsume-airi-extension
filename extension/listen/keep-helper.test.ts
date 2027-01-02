import { describe, expect, it } from 'vitest'

import { FakeTime } from '../watch/test-support'
import { fakeSpawn } from './asr/test-support'
import { keepHelper, STABLE_SECONDS } from './keep-helper'

function rig(replay = false) {
  const time = new FakeTime()
  const programs = fakeSpawn()
  const lines: string[] = []
  const told: boolean[] = []
  const helper = keepHelper({
    spawn: programs.spawn,
    time,
    command: 'natsume-keys',
    args: ['1'],
    onLine: line => void lines.push(line),
    retrying: on => void told.push(on),
    replay,
  })
  const child = () => programs.children.at(-1)!
  return { time, programs, lines, told, helper, child }
}

describe('a helper of listening', () => {
  it('is still started again after ten exits in a row, and works as before once it comes up', () => {
    const r = rig()
    const waits = [5, 15, 60, 60, 60, 60, 60, 60, 60, 60]
    for (const [exit, seconds] of waits.entries()) {
      r.child().die()
      r.time.advance(seconds - 1)
      expect(r.programs.children).toHaveLength(exit + 1)
      r.time.advance(1)
      expect(r.programs.children).toHaveLength(exit + 2)
    }
    expect(r.told).toEqual(waits.map(() => true))
    r.child().say({ ready: true })
    expect(r.told.at(-1)).toBe(false)
    r.child().say({ key: 'escape' })
    expect(r.lines).toEqual(['{"ready":true}', '{"key":"escape"}'])
    r.helper.send('talk on')
    expect(r.child().written).toEqual(['talk on\n'])
    expect(r.time.pending).toBe(0)
  })

  it('counts anew after one that ran for a while', () => {
    const r = rig()
    r.child().die()
    r.time.advance(5)
    r.child().die()
    r.time.advance(15)
    r.time.advance(STABLE_SECONDS)
    r.child().die()
    r.time.advance(5)
    expect(r.programs.children).toHaveLength(4)
  })

  it.each([[true, ['talk on\n']], [false, []]])('gives a new one the newest line only with replay (%s)', (replay, written) => {
    const r = rig(replay)
    r.helper.send('talk on')
    r.child().die()
    r.time.advance(5)
    expect(r.child().written).toEqual(written)
  })

  it('is not started again after it was stopped', () => {
    const r = rig()
    r.child().die()
    r.helper.stop()
    r.time.advance(60)
    expect(r.programs.children).toHaveLength(1)
    expect(r.time.pending).toBe(0)
  })
})
