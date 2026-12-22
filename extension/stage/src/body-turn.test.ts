import { describe, expect, it } from 'vitest'

import { createBodyTurn } from './body-turn'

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
