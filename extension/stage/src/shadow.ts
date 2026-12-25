/**
 * The soft shadow where she touches what she stands or sits on. It gets smaller and fainter as she leaves the
 * ground, wider and darker as she lands, and goes toward the side that she leans to. She has none while she is
 * held or in the air. It does not touch the page, so a test can run it. `shadow-view.ts` puts it on the page,
 * behind her: it takes no part in the hit mask, so a press on it goes through.
 */

import type { Deform, FigureTransform, Point, Support } from './figure-motion'
import type { Rect, Size } from './geometry'

import { transformPoint } from './figure-motion'

/** What her feet stand on: the bottom of the screen, or the top edge of a window. */
export type Surface = 'floor' | 'ledge'

/** An ellipse in the window: its middle, its sides, how strong it is, and its turn in radians. */
export interface Shadow {
  x: number
  y: number
  width: number
  height: number
  opacity: number
  angle: number
}

export interface ShadowInput {
  support: Support
  /** She sits on the board of the swing, not on the edge of the window itself. */
  onBoard: boolean
  surface: Surface
  /** The drawn body at rest. */
  body: Rect
  /** The seat line, when she sits. */
  seatY: number | undefined
  /** The offsets of this frame, the point that they turn about, and the bend. */
  transform: Readonly<FigureTransform>
  pivot: Point
  deform: Deform | undefined
  window: Size
}

/** The width as a share of the width of the drawn body, the height as a share of that width, and the strength. */
const LOOKS = Object.freeze({
  floor: { width: 0.68, height: 0.17, opacity: 0.8 },
  // On the edge of a window the line is thin, so the shadow is flatter and a little stronger.
  ledge: { width: 0.6, height: 0.13, opacity: 0.95 },
  seat: { width: 0.5, height: 0.12, opacity: 0.55 },
  board: { width: 0.56, height: 0.12, opacity: 0.75 },
})
/** How much of the lean of her weight the shadow takes. */
const LEAN_SHARE = 0.35
/** At this height over the ground, as a share of her height, the shadow is half as strong. */
const HALF_HEIGHT = 0.12
/** Behind the bottom edge by this share of her height, she has no shadow. */
const GONE_SINK = 0.25
/** A dip of a tenth of her height shows as much as a fifth: a knee that gives is seen in the shadow. */
const PRESSED_PER_DIP = 2

export function contactShadow(input: ShadowInput): Shadow | undefined {
  const { support, body, transform, pivot, deform, window, seatY } = input
  if (support === 'grip' || support === 'air' || !(body.width > 0))
    return undefined
  const middle = body.x + body.width / 2

  if (support === 'seat') {
    if (seatY === undefined)
      return undefined
    const look = input.onBoard ? LOOKS.board : LOOKS.seat
    const at = transformPoint(transform, pivot, { x: middle, y: seatY })
    const width = body.width * look.width
    return { x: at.x, y: at.y, width, height: width * look.height, opacity: look.opacity, angle: input.onBoard ? transform.angle : 0 }
  }

  const look = LOOKS[input.surface]
  const feet = { x: middle, y: body.y + body.height }
  const contact = transformPoint(transform, pivot, feet)
  // Where the weight of the part that turns is, over the belt.
  const weight = { x: middle, y: body.y + body.height / 3 }
  const weightNow = transformPoint(transform, pivot, deform ? deform(weight) : weight)
  const off = Math.max(0, -transform.y) / (body.height * HALF_HEIGHT)
  const behind = Math.max(0, transform.y) / (body.height * GONE_SINK)
  // Her knees give behind the skirt: the shadow gets a little wider and darker.
  const pressed = Math.max(0, transform.dip / body.height) * PRESSED_PER_DIP
  const width = body.width * look.width * (1 + pressed * 1.4) / (1 + off * 0.35)
  const height = body.width * look.width * look.height / (1 + off * 0.35)
  return {
    x: contact.x + (weightNow.x - contact.x) * LEAN_SHARE,
    // It stays on the ground while she leaves it, and inside the window, which ends just under her soles.
    y: Math.min(feet.y, window.height - body.width * look.width * look.height / 2),
    width,
    height,
    opacity: Math.max(0, Math.min(1, look.opacity * (1 + pressed * 1.5) / (1 + off) * (1 - behind))),
    angle: 0,
  }
}

const IN_TAU_MS = 90
const OUT_TAU_MS = 45

/** Lets the shadow come and go softly. Its place follows her at once. */
export function createShadowFade() {
  let shown: Shadow | undefined
  let lastAt: number | undefined
  let moving = false
  return {
    step(wanted: Shadow | undefined, nowMs: number): Shadow | undefined {
      const dt = lastAt === undefined ? 0 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      const goal = wanted?.opacity ?? 0
      const from = shown?.opacity ?? 0
      let opacity = from + (goal - from) * (1 - Math.exp(-dt / (goal > from ? IN_TAU_MS : OUT_TAU_MS)))
      if (Math.abs(goal - opacity) < 0.01)
        opacity = goal
      moving = opacity !== goal
      const place = wanted ?? shown
      shown = place && opacity > 0 ? { ...place, opacity } : undefined
      return shown
    },
    get moving(): boolean {
      return moving
    },
  }
}
