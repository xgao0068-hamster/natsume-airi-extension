import { describe, expect, it } from 'vitest'

import { createMeter } from './frame-stats'

function setup() {
  let now = 0
  const marks: string[] = []
  const meter = createMeter({ now: () => now, mark: name => marks.push(name) })
  const model = {
    spent: 4,
    update() {
      now += this.spent
      return 'updated'
    },
  }
  meter.timeCalls(model, 'update', 'model')
  return { meter, model, marks, pass: (ms: number) => { now += ms } }
}

describe('the numbers of a frame (PRO-1275)', () => {
  it('takes nothing and reports nothing until it is on', () => {
    const f = setup()
    expect(f.model.update()).toBe('updated')
    f.meter.count('refresh')
    f.pass(2000)
    expect(f.meter.report()).toBeUndefined()
    expect(f.marks).toEqual([])
  })

  it('reports each second how often each part ran and how long it took', () => {
    const f = setup()
    f.meter.on = true
    f.model.update()
    f.model.update()
    f.meter.count('refresh')
    expect(f.meter.report()).toBeUndefined()
    f.pass(992)
    expect(f.meter.report()).toEqual({ seconds: 1, parts: { model: { calls: 2, ms: 8 }, refresh: { calls: 1, ms: 0 } } })
    expect(f.marks).toEqual(['model', 'model'])
    f.pass(1000)
    expect(f.meter.report()).toEqual({ seconds: 1, parts: {} })
  })

  it('leaves a target without the method as it is', () => {
    const { meter } = setup()
    const target = {}
    meter.timeCalls(target, 'update', 'model')
    meter.timeCalls(undefined, 'update', 'model')
    expect(target).toEqual({})
  })
})
