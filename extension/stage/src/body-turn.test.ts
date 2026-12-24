import { describe, expect, it } from 'vitest'

import { createBodyTurn, speakingYaw } from './body-turn'

describe('createBodyTurn', () => {
  it('starts on the front', () => {
    expect(createBodyTurn().yawDeg).toBe(0)
  })

  it('wraps a yaw from the message range into one turn', () => {
    const turn = createBodyTurn()

    expect(turn.set(270)).toBe(-90)
    expect(turn.yawDeg).toBe(-90)
    expect(turn.set(-360)).toBe(0)
    expect(turn.set(360)).toBe(0)
    expect(turn.set(-180)).toBe(180)
    expect(turn.set(180)).toBe(180)
  })

  it('takes a value that is not a number as the front', () => {
    const turn = createBodyTurn(90)

    expect(turn.set(Number.NaN)).toBe(0)
    expect(turn.yawDeg).toBe(0)
  })

  it('wraps the initial yaw too', () => {
    expect(createBodyTurn(450).yawDeg).toBe(90)
  })
})

describe('speakingYaw (PRO-1285)', () => {
  it('turns a side to the three-quarter direction of that side while she stands and speaks', () => {
    expect(speakingYaw(-90, true, true)).toBe(-45)
    expect(speakingYaw(90, true, true)).toBe(45)
    expect(speakingYaw(270, true, true)).toBe(-45)
  })

  it('leaves the other directions, a silent one, and one that does not stand', () => {
    for (const yaw of [0, -45, 45, 180])
      expect(speakingYaw(yaw, true, true)).toBe(yaw)
    expect(speakingYaw(-90, false, true)).toBe(-90)
    expect(speakingYaw(-90, true, false)).toBe(-90)
  })
})
