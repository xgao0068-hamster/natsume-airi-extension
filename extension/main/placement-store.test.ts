import { describe, expect, it } from 'vitest'

import { encodePlacement, loadOldPlacement, loadPlacement } from './placement-store'

const read = (text: string) => async () => text

describe('the kept place', () => {
  it('reads a size, with a place on the Dock or without', async () => {
    expect(await loadPlacement('/p', read('{"v":1,"scale":1.5}'))).toEqual({ scale: 1.5 })
    expect(await loadPlacement('/p', read('{"v":1,"scale":1,"footX":-12.5}'))).toEqual({ scale: 1, footX: -12.5 })
  })

  it('takes a file that is missing, too large, or not JSON for no place', async () => {
    const missing = async () => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    }
    expect(await loadPlacement('/p', missing)).toBeUndefined()
    expect(await loadPlacement('/p', read(`{"v":1,"scale":1,"pad":"${'x'.repeat(2000)}"}`))).toBeUndefined()
    expect(await loadPlacement('/p', read('{'))).toBeUndefined()
    expect(await loadPlacement('/p', read(''))).toBeUndefined()
  })

  it('takes a wrong version, a size out of range, a place that is not finite, and an extra field for no place', async () => {
    for (const text of [
      '{"v":2,"scale":1}',
      '{"scale":1}',
      '{"v":1,"scale":0}',
      '{"v":1,"scale":4.5}',
      '{"v":1,"scale":"2"}',
      '{"v":1,"scale":1,"footX":1e9}',
      '{"v":1,"scale":1,"footX":null}',
      '{"v":1,"scale":1,"footX":40,"footY":-1e9}',
      '{"v":1,"scale":1,"footX":40,"footY":null}',
      '{"v":1,"scale":1,"title":"x"}',
      '[]',
      'null',
    ])
      expect(await loadPlacement('/p', read(text)), text).toBeUndefined()
  })

  it('writes what it reads, as one line', async () => {
    const text = encodePlacement({ scale: 2, footX: 40 })
    expect(text).toBe('{"v":1,"scale":2,"footX":40}\n')
    expect(await loadPlacement('/p', read(text))).toEqual({ scale: 2, footX: 40 })
    expect(encodePlacement({ scale: 1 })).toBe('{"v":1,"scale":1}\n')
    const stacked = { scale: 1.5, footX: 40, footY: -390 }
    expect(await loadPlacement('/p', read(encodePlacement(stacked)))).toEqual(stacked)
  })

  it('reads the place of an earlier version once as her feet (PRO-1689)', async () => {
    // The left edge of a frame of 540 points at the size 1.5, and its vertical middle on a Dock edge at 900.
    expect(await loadOldPlacement('/p', read('{"v":1,"scale":1.5,"dockX":200,"dockY":512}'))).toEqual({ scale: 1.5, footX: 470, footY: 900 })
    expect(await loadOldPlacement('/p', read('{"v":1,"scale":2}'))).toEqual({ scale: 2 })
    // Each file has its own names, so one is never taken for the other.
    expect(await loadPlacement('/p', read('{"v":1,"scale":1,"dockX":200}'))).toBeUndefined()
    expect(await loadOldPlacement('/p', read('{"v":1,"scale":1,"footX":200}'))).toBeUndefined()
  })
})
