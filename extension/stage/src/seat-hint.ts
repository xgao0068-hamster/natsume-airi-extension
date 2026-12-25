import type { Rect, Size } from './geometry'

/**
 * The line that shows where she will sit, and the swing under her when she sits below the top edge of a window:
 * a wooden board on two ropes that hang from the top of the stage window.
 * While the seat is sure, a see-through board shows where the swing will be.
 *
 * The rules of the seat (which edge takes her, and when the line is sure) are in `body/window-seat.ts`, and the
 * body process sends the line in screen points. This file only turns it into places in the stage window, so
 * a test can run it. The page draws the line with CSS and the swing with SVG (`seat-hint-view.ts`).
 */

/** The look of the line, in CSS pixels. A dashed line is a hint, and a solid one is sure. */
export const HINT_LINE = Object.freeze({
  thickness: 2,
  /** The ends of the line do not touch the sides of the window, so the line is not cut by it. */
  inset: 2,
  /** A line shorter than this is not drawn. */
  minWidth: 12,
})

/** The share of the width of her figure that the board takes. */
export const BOARD_FIGURE_SHARE = 0.85

export interface ScreenHint {
  state: 'hint' | 'sure'
  /** The ends and the height of the line, in screen points. */
  x1: number
  x2: number
  y: number
}

export interface HintLine {
  state: 'hint' | 'sure'
  /** The line in the stage window, in CSS pixels. `top` is the top of the line. */
  left: number
  top: number
  width: number
}

/**
 * The line in the stage window for a line in screen points, or `undefined` when none of it is in the window.
 * `origin` is the top left corner of the window in screen points. The line is cut to the window.
 */
export function hintLineInWindow(hint: ScreenHint, origin: { x: number, y: number }, window: Size): HintLine | undefined {
  if (![hint.x1, hint.x2, hint.y, origin.x, origin.y].every(Number.isFinite))
    return undefined
  const left = Math.max(HINT_LINE.inset, Math.min(hint.x1, hint.x2) - origin.x)
  const right = Math.min(window.width - HINT_LINE.inset, Math.max(hint.x1, hint.x2) - origin.x)
  const top = hint.y - origin.y - HINT_LINE.thickness / 2
  if (right - left < HINT_LINE.minWidth)
    return undefined
  if (top + HINT_LINE.thickness <= 0 || top >= window.height)
    return undefined
  return { state: hint.state, left, top, width: right - left }
}

export interface BoardBox {
  left: number
  top: number
  width: number
  height: number
}

/** The thickness of the board, in CSS pixels. A wider board is thicker. */
export function boardThickness(width: number): number {
  return Math.round(Math.max(8, Math.min(16, width * 0.07)))
}

/**
 * The board under her when she sits below the top edge of a window. Its top is the seat line of the sit pose,
 * and it is centered under her figure, a little narrower than the figure. Like the line, it stays inside the
 * window, so a side of it is not cut off.
 */
export function boardBox(window: Size, figure: Rect, seatY: number): BoardBox {
  const width = Math.min(window.width - 2 * HINT_LINE.inset, figure.width * BOARD_FIGURE_SHARE)
  const centered = figure.x + (figure.width - width) / 2
  return {
    left: Math.max(HINT_LINE.inset, Math.min(window.width - HINT_LINE.inset - width, centered)),
    top: seatY,
    width,
    height: boardThickness(width),
  }
}

/** The sizes and colors of the swing. They are the same on a light and on a dark background. */
export const SWING = Object.freeze({
  /** The ropes start this far above the window, so they stay whole while the board drops in. */
  ropeAbove: 40,
  /** The distance from an end of the board to its rope, as a share of the width. */
  ropeInset: 0.07,
  ropeWidth: 2.4,
  /** The distance between two turns of the twisted rope. */
  twist: 4,
  rope: '#e6d5b3',
  ropeTwist: '#ac9066',
  ropeRim: '#8a7150',
  woodTop: '#c48d5e',
  woodFront: '#8c5836',
  woodLight: '#e4bb8c',
  woodGrain: '#6f4228',
  woodRim: '#5c3721',
  shadow: '#24160e',
})

/**
 * A slow motion of one part of a drawing: a `sway` turns it a little both ways about the point (`x`, `y`) of the
 * drawing, and a `glow` makes it brighter and fainter.
 */
export interface Motion {
  kind: 'sway' | 'glow'
  x: number
  y: number
  /** The angle to each side, for a sway. */
  degrees: number
  /** The time of one way, and where in it the motion begins. */
  seconds: number
  delay: number
}

export interface Shape {
  tag: 'rect' | 'path' | 'ellipse' | 'circle' | 'g' | 'defs' | 'linearGradient' | 'radialGradient' | 'stop'
  /** Presentation attributes of SVG. The policy of the page does not allow a style attribute. */
  attrs: Readonly<Record<string, string | number>>
  children?: readonly Shape[]
  motion?: Motion
}

/** A motion as `animate` of an element takes it. The element turns about `transformOrigin`. */
export function motionAnimation(motion: Motion): { transformOrigin: string, keyframes: Keyframe[], timing: KeyframeAnimationOptions } {
  return {
    transformOrigin: `${motion.x}px ${motion.y}px`,
    keyframes: motion.kind === 'sway'
      ? [{ transform: `rotate(${-motion.degrees}deg)` }, { transform: `rotate(${motion.degrees}deg)` }]
      // The one frame is the start. The way ends at the full strength of the element.
      : [{ opacity: 0.6, offset: 0 }],
    timing: {
      duration: motion.seconds * 1000,
      delay: motion.delay * 1000,
      iterations: Number.POSITIVE_INFINITY,
      direction: 'alternate',
      easing: 'ease-in-out',
    },
  }
}

/** A number with at most two decimals. */
export function round(value: number): number {
  return Math.round(value * 100) / 100
}

/** The place of the two ropes, from the left end of the board. */
export function ropePlaces(width: number): [left: number, right: number] {
  const inset = round(Math.max(5, width * SWING.ropeInset))
  return [inset, round(width - inset)]
}

export function strokePath(d: string, stroke: string, strokeWidth: number, opacity = 1): Shape {
  return { tag: 'path', attrs: { d, 'fill': 'none', stroke, 'stroke-width': strokeWidth, 'stroke-linecap': 'round', 'opacity': opacity } }
}

/**
 * The wooden board alone, with its top at `top`: a darker front edge, the lit top over it, and the grain.
 * The swing draws it with a rim around it. The board that shows the seat while she is held has no rim.
 */
export function plankShapes(width: number, top: number, height: number, rim: boolean): Shape[] {
  const front = { x: 0, y: top, width: round(width), height, rx: 3.5, fill: SWING.woodFront }
  const face = round(height * 0.45)
  const at = (share: number): number => round(width * share)
  return [
    { tag: 'rect', attrs: rim ? { ...front, 'stroke': SWING.woodRim, 'stroke-width': 1 } : front },
    { tag: 'rect', attrs: { x: 0.5, y: round(top + 0.5), width: round(width - 1), height: face, rx: 3, fill: SWING.woodTop } },
    strokePath(`M 3 ${round(top + 1.4)} H ${round(width - 3)}`, SWING.woodLight, 1, 0.85),
    strokePath(`M ${at(0.08)} ${round(top + face * 0.6)} Q ${at(0.26)} ${round(top + face * 0.3)} ${at(0.46)} ${round(top + face * 0.65)}`, SWING.woodGrain, 0.8, 0.35),
    strokePath(`M ${at(0.55)} ${round(top + height * 0.68)} Q ${at(0.72)} ${round(top + height * 0.58)} ${at(0.93)} ${round(top + height * 0.72)}`, SWING.woodGrain, 0.8, 0.45),
    strokePath(`M ${at(0.14)} ${round(top + height * 0.76)} Q ${at(0.28)} ${round(top + height * 0.86)} ${at(0.42)} ${round(top + height * 0.74)}`, SWING.woodGrain, 0.8, 0.4),
  ]
}

/**
 * The see-through board while the seat is sure, in the stage window, or `undefined` when none of it is in the
 * window. It has the size of the board of the swing and the middle of the line, so it is at the place where the
 * swing shows after she is let go. It is not kept inside the window: it stays where the seat is on the screen.
 */
export function ghostBox(hint: ScreenHint, origin: { x: number, y: number }, window: Size, figure: Rect | undefined): BoardBox | undefined {
  if (![hint.x1, hint.x2, hint.y, origin.x, origin.y].every(Number.isFinite))
    return undefined
  const width = figure ? boardBox(window, figure, 0).width : Math.abs(hint.x2 - hint.x1)
  const left = (hint.x1 + hint.x2) / 2 - origin.x - width / 2
  const top = hint.y - origin.y
  const height = boardThickness(width)
  if (width < HINT_LINE.minWidth || left + width <= 0 || left >= window.width || top + height <= 0 || top >= window.height)
    return undefined
  return { left, top, width, height }
}

/**
 * The shapes of the swing, back to front. The origin is the left end of the board at the top of the window, so
 * the board begins at `box.top`: the seat line. The page puts them all behind her.
 */
export function swingShapes(box: BoardBox): Shape[] {
  const { width, top, height } = box
  const w = SWING.ropeWidth
  const shapes: Shape[] = []
  const line = (d: string, stroke: string, strokeWidth: number, opacity = 1): void => {
    shapes.push(strokePath(d, stroke, strokeWidth, opacity))
  }
  const oval = (cx: number, cy: number, rx: number, ry: number, attrs: Shape['attrs']): void => {
    shapes.push({ tag: 'ellipse', attrs: { cx: round(cx), cy: round(cy), rx: round(rx), ry: round(ry), ...attrs } })
  }

  // A soft shadow below the board: three faint ovals, one over the other.
  for (const share of [0.5, 0.42, 0.32])
    oval(width / 2, top + height + 5, width * share, height * share, { fill: SWING.shadow, opacity: 0.06 })

  const ropes = ropePlaces(width)
  for (const x of ropes) {
    const rope = `M ${x} ${-SWING.ropeAbove} V ${round(top + 1)}`
    line(rope, SWING.ropeRim, w + 1.2)
    line(rope, SWING.rope, w)
    let turns = ''
    for (let y = -SWING.ropeAbove + SWING.twist; y < top - 2; y += SWING.twist)
      turns += `M ${round(x - w / 2)} ${round(y + 1)} L ${round(x + w / 2)} ${round(y - 1)} `
    line(turns.trim(), SWING.ropeTwist, 0.9)
  }

  shapes.push(...plankShapes(width, top, height, true))

  // The knots: the rope goes through the board, with a turn above it and a short end below.
  for (const x of ropes) {
    const knot = { 'fill': SWING.rope, 'stroke': SWING.ropeRim, 'stroke-width': 0.8 }
    oval(x, top + 1, w * 1.3, w * 0.85, knot)
    line(`M ${x} ${round(top + height)} l -1 ${round(w * 2.2)}`, SWING.rope, w * 0.8)
    oval(x, top + height + w * 0.5, w * 1.1, w * 0.8, knot)
  }
  return shapes
}
