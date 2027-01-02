import { describe, expect, it } from 'vitest'

import { GESTURE_NAMES, kneesOf } from '../../shared/performances'
import { AIR_POSE_IDS } from './pose'
import { AIR_KEEP_MS, TEXTURE_KEEP_MS, toRelease, unitOf } from './release'

describe('the table of what is released (PRO-1687)', () => {
  it('keeps her front and her three-quarter directions for as long as the stage', () => {
    for (const yaw of [0, -45, 45])
      expect(unitOf('standing', yaw), `${yaw}`).toBeUndefined()
  })

  it('releases each side, her back, the carried pose, and the sit pose on its own', () => {
    const units = [unitOf('standing', -90), unitOf('standing', 90), unitOf('standing', 180), unitOf('carry', 0), unitOf('sit', 0)]
    expect(units).toEqual(['standing:-90', 'standing:90', 'standing:180', 'carry:0', 'sit:0'])
    for (const name of units) {
      expect(toRelease([{ name: name!, usedAt: 0 }], TEXTURE_KEEP_MS - 1)).toEqual([])
      expect(toRelease([{ name: name!, usedAt: 0 }], TEXTURE_KEEP_MS)).toEqual([name])
    }
  })

  it('releases the three of the air as one', () => {
    for (const pose of AIR_POSE_IDS)
      expect(unitOf(pose, 0)).toBe('air')
    expect(toRelease([{ name: 'air', usedAt: 0 }], AIR_KEEP_MS - 1)).toEqual([])
    expect(toRelease([{ name: 'air', usedAt: 0 }], AIR_KEEP_MS)).toEqual(['air'])
  })

  it('goes by the name for a gesture, and never releases one that has a body of its own', () => {
    for (const name of GESTURE_NAMES)
      expect(unitOf(name, 0), name).toBe(kneesOf(name) ? undefined : name)
  })

  it('does not let another kind take the place of the newest gesture', () => {
    const idle = [{ name: 'standing:90' as const, usedAt: 900 }, { name: 'wave' as const, usedAt: 500 }]
    expect(toRelease(idle, 1000)).toEqual([])
  })
})
