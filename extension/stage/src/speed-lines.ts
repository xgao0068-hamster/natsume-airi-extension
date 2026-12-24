/**
 * The short lines that say that something was fast: behind her while she is thrown, beside her waist when she
 * turns in one of her own actions, and from her mouth when a sneeze comes out. They are there for a few frames
 * and do not trail. It does not touch the page, so a test can run it. The canvas of the marks draws them.
 */

import type { Point } from './figure-motion'
import type { Rect } from './geometry'

export interface Streak {
  from: Point
  to: Point
  alpha: number
  /** The width of the line, in window points. */
  width: number
}

/** The speed of her window, in points per second, at which lines come, and at which they are at their strongest. */
export const STREAK_SPEED = 900
export const STREAK_FULL_SPEED = 2600
/** How long the lines of a turn and of a sneeze stay, in milliseconds. */
export const TURN_STREAK_MS = 70
export const BURST_STREAK_MS = 110

export interface StreakInput {
  nowMs: number
  /** The speed of her window while she is thrown, else none. */
  velocity: Point
  /** She turned to another direction in this frame. */
  turned: boolean
  /** A sneeze comes out in this frame. */
  burst: boolean
  body: Rect
  mouth: Point
  /** Window points for one point of the design window. */
  scale: number
}

function behind(velocity: Point, body: Rect, scale: number): Streak[] {
  const speed = Math.hypot(velocity.x, velocity.y)
  if (!(speed > STREAK_SPEED))
    return []
  const strength = Math.min(1, (speed - STREAK_SPEED) / (STREAK_FULL_SPEED - STREAK_SPEED))
  const back = { x: -velocity.x / speed, y: -velocity.y / speed }
  const across = { x: -back.y, y: back.x }
  const middle = { x: body.x + body.width / 2, y: body.y + body.height / 2 }
  const reach = Math.min(body.width, body.height) * 0.42
  const length = (14 + 22 * strength) * scale
  return [-0.7, 0, 0.7].map((side, index) => {
    const start = {
      x: middle.x + back.x * reach * (index === 1 ? 1.1 : 0.9) + across.x * reach * side,
      y: middle.y + back.y * reach * (index === 1 ? 1.1 : 0.9) + across.y * reach * side,
    }
    return { from: start, to: { x: start.x + back.x * length, y: start.y + back.y * length }, alpha: 0.35 + 0.45 * strength, width: 2.5 * scale }
  })
}

function around(body: Rect, scale: number): Streak[] {
  const middle = body.x + body.width / 2
  const y = body.y + body.height * 0.72
  const half = body.width * 0.55
  return ([[-1, 0], [1, 0], [-1, 1], [1, 1]] as const).map(([side, row]) => {
    const from = { x: middle + side * half, y: y + row * 9 * scale - side * 4 * scale }
    return { from, to: { x: from.x + side * 13 * scale, y: from.y - side * 5 * scale }, alpha: 0.6, width: 2 * scale }
  })
}

function out(mouth: Point, scale: number): Streak[] {
  return ([[-1, 0.15], [-0.9, 0.6], [1, 0.15], [0.9, 0.6]] as const).map(([x, y]) => ({
    from: { x: mouth.x + x * 15 * scale, y: mouth.y + y * 15 * scale },
    to: { x: mouth.x + x * 30 * scale, y: mouth.y + y * 30 * scale },
    alpha: 0.75,
    width: 2.2 * scale,
  }))
}

export function createSpeedLines() {
  let turnUntil = Number.NEGATIVE_INFINITY
  let burstUntil = Number.NEGATIVE_INFINITY
  return {
    step(input: StreakInput): Streak[] {
      if (input.turned)
        turnUntil = input.nowMs + TURN_STREAK_MS
      if (input.burst)
        burstUntil = input.nowMs + BURST_STREAK_MS
      return [
        ...behind(input.velocity, input.body, input.scale),
        ...(input.nowMs < turnUntil ? around(input.body, input.scale) : []),
        ...(input.nowMs < burstUntil ? out(input.mouth, input.scale) : []),
      ]
    },
    clear(): void {
      turnUntil = burstUntil = Number.NEGATIVE_INFINITY
    },
  }
}
