import type { Motion } from './seat-hint'
import type { SeatPart } from './seat-motion'

import { describe, expect, it } from 'vitest'

import { SeatMotion } from './seat-motion'

const SWAY: Motion = { kind: 'sway', x: 1, y: 2, degrees: 1.5, seconds: 5, delay: -1 }

/** A part that keeps what is done with its animations. An animation runs until it is paused. */
function part() {
  const made: Array<{ state: 'running' | 'paused' | 'cancelled', currentTime: number }> = []
  const target: SeatPart['target'] = {
    animate: () => {
      const animation = {
        state: 'running' as 'running' | 'paused' | 'cancelled',
        currentTime: 0,
        pause: () => { animation.state = 'paused' },
        cancel: () => { animation.state = 'cancelled' },
      }
      made.push(animation)
      return animation
    },
  }
  return { made, seat: { target, motion: SWAY } }
}

function seat(reducedMotion = () => false) {
  const motion = new SeatMotion(reducedMotion)
  const leaf = part()
  motion.set([leaf.seat])
  return { motion, leaf }
}

describe('the motion on the seat', () => {
  it('never runs by itself: the frames of the stage give it its time', () => {
    const { motion, leaf } = seat()
    motion.step(33, true)
    expect(leaf.made).toMatchObject([{ state: 'paused', currentTime: 0 }])
    motion.step(33, true)
    motion.step(34, true)
    expect(leaf.made).toMatchObject([{ state: 'paused', currentTime: 67 }])
  })

  it('holds where it is while she is still, and goes on from there', () => {
    const { motion, leaf } = seat()
    motion.step(33, true)
    motion.step(33, true)
    motion.step(33, false)
    motion.step(33, false)
    expect(leaf.made[0]!.currentTime).toBe(33)
    motion.step(33, true)
    expect(leaf.made).toMatchObject([{ state: 'paused', currentTime: 66 }])
  })

  it('leaves a seat at rest that was never to move', () => {
    const { motion, leaf } = seat()
    motion.step(33, false)
    expect(leaf.made).toHaveLength(0)
  })

  it('does not move with reduced motion, and holds when it is asked for', () => {
    let reduced = true
    const { motion, leaf } = seat(() => reduced)
    motion.step(33, true)
    expect(leaf.made).toHaveLength(0)
    reduced = false
    motion.step(33, true)
    motion.step(33, true)
    reduced = true
    motion.step(33, true)
    expect(leaf.made[0]!.currentTime).toBe(33)
  })

  it('starts anew with a new drawing, and drops the old one', () => {
    const { motion, leaf } = seat()
    motion.step(33, true)
    motion.step(33, true)
    const next = part()
    motion.set([next.seat])
    motion.step(33, true)
    expect(leaf.made[0]!.state).toBe('cancelled')
    expect(next.made).toMatchObject([{ state: 'paused', currentTime: 0 }])
    motion.set([])
    motion.step(33, true)
    expect(next.made).toMatchObject([{ state: 'cancelled' }])
  })
})
