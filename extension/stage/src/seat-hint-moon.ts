/**
 * The night seat: a crescent moon that comes from the back left to under her, with its thick part at the seat line
 * and a sharp horn on the right. A thin thread from the top of the screen holds its upper horn, and three small
 * stars hang beside it.
 *
 * Every place is fixed data, in the units of a stage window of 216 x 312 with the seat line at 245. The moon grows
 * with the board, and it is made smaller when it would leave the window.
 */
import type { Size } from './geometry'
import type { BoardBox, Shape } from './seat-hint'

import { round, strokePath, SWING } from './seat-hint'

/** The point of the units that is in the middle of the board, on the seat line. */
const ANCHOR = { x: 108, y: 245 } as const
/** The width of the board in these units. */
const MOON_BOARD = 160
/** How far the drawing goes from the anchor: to the left, to the right, and down. */
const REACH = { left: 111, right: 108, below: 31 } as const

/** The crescent is the first circle without the second one. */
const OUTER = { x: 106, y: 166, r: 103 } as const
const INNER = { x: 119, y: 139, r: 96 } as const
const GLOW_RADIUS = 106
/** The light around the crescent: wide faint strokes, one over the other. Their widths and opacities. */
const HALO = [[11, 0.09], [7, 0.13], [4, 0.2]] as const

interface Point { x: number, y: number }

/** The two places where the circles cross: the horns of the moon. */
function horns(): [upper: Point, right: Point] {
  const dx = INNER.x - OUTER.x
  const dy = INNER.y - OUTER.y
  const d = Math.hypot(dx, dy)
  const along = (OUTER.r ** 2 - INNER.r ** 2 + d ** 2) / (2 * d)
  const across = Math.sqrt(OUTER.r ** 2 - along ** 2)
  const mid = { x: OUTER.x + along * dx / d, y: OUTER.y + along * dy / d }
  return [
    { x: mid.x + across * dy / d, y: mid.y - across * dx / d },
    { x: mid.x - across * dy / d, y: mid.y + across * dx / d },
  ]
}

const [UPPER_HORN, RIGHT_HORN] = horns()

/** The shallow pits: their middles and radii. All of them are on the lit part. */
const PITS = [[28, 222, 6], [52, 244, 8], [104, 256, 6], [146, 250, 4.5]] as const

/** The stars: the place, the height where the thread ends, the size, and the sway. */
const STARS = [
  { x: 186, y: 44, size: 1, degrees: 1, seconds: 5.4, delay: -2 },
  { x: 204, y: 92, size: 0.7, degrees: 1.5, seconds: 4.4, delay: -0.7 },
  { x: 18, y: 60, size: 0.8, degrees: 1.2, seconds: 6.3, delay: -3.5 },
] as const
const STAR_POINTS = [[0, -7], [2, -2], [7, -2], [3, 1.5], [4.5, 7], [0, 3.8], [-4.5, 7], [-3, 1.5], [-7, -2], [-2, -2]] as const
const THREAD = '#d9c48a'

interface Frame {
  k: number
  x: (value: number) => number
  y: (value: number) => number
}

/** Maps the units to the drawing, whose origin is the left end of the board at the top of the window. */
function frame(box: BoardBox, window: Size): Frame {
  const middle = box.left + box.width / 2
  const k = Math.max(0, Math.min(
    box.width / MOON_BOARD,
    middle / REACH.left,
    (window.width - middle) / REACH.right,
    (window.height - box.top) / REACH.below,
  ))
  return {
    k,
    x: value => round(box.width / 2 + (value - ANCHOR.x) * k),
    y: value => round(box.top + (value - ANCHOR.y) * k),
  }
}

function gradients(id: string): Shape {
  const stop = (offset: number, color: string, opacity = 1): Shape =>
    ({ tag: 'stop', attrs: { offset, 'stop-color': color, 'stop-opacity': opacity } })
  return {
    tag: 'defs',
    attrs: {},
    children: [
      { tag: 'linearGradient', attrs: { id: `${id}-moon`, x1: 0, y1: 0, x2: 1, y2: 1 }, children: [stop(0, '#fff3c9'), stop(0.6, '#f7d98a'), stop(1, '#e2b45c')] },
      // The glow fades to the same color, so it does not turn gray on a light background.
      { tag: 'radialGradient', attrs: { id: `${id}-glow` }, children: [stop(0.45, '#ffe9a8', 0.16), stop(0.75, '#ffe9a8', 0.09), stop(1, '#ffe9a8', 0)] },
    ],
  }
}

/** The shapes of the moon, its glow, its thread, and the stars, back to front. */
export function moonShapes(box: BoardBox, window: Size, id: string): Shape[] {
  const { k, x, y } = frame(box, window)
  const outer = round(OUTER.r * k)
  const inner = round(INNER.r * k)
  const horn = { x: x(UPPER_HORN.x), y: y(UPPER_HORN.y) }
  const tip = { x: x(RIGHT_HORN.x), y: y(RIGHT_HORN.y) }

  const crescent = `M ${horn.x} ${horn.y} A ${outer} ${outer} 0 1 0 ${tip.x} ${tip.y} A ${inner} ${inner} 0 1 1 ${horn.x} ${horn.y} Z`

  const stars = STARS.map((star): Shape => {
    const size = star.size * k
    const end = Math.max(0, y(star.y))
    const middle = end + 6 * size
    const points = STAR_POINTS.map(([px, py]) => `${round(x(star.x) + px * size)} ${round(middle + py * size)}`)
    return {
      tag: 'g',
      attrs: {},
      motion: { kind: 'sway', x: x(star.x), y: -SWING.ropeAbove, degrees: star.degrees, seconds: star.seconds, delay: star.delay },
      children: [
        strokePath(`M ${x(star.x)} ${-SWING.ropeAbove} V ${round(middle - 6 * size)}`, THREAD, 0.7),
        { tag: 'path', attrs: { 'd': `M ${points.join(' L ')} Z`, 'fill': '#f8dd92', 'stroke': '#d3a552', 'stroke-width': 0.7, 'stroke-linejoin': 'round' } },
      ],
    }
  })

  return [
    gradients(id),
    // The outer group lets the light come up when the moon arrives, and the inner one breathes.
    {
      tag: 'g',
      attrs: { class: 'seat-halo' },
      children: [{
        tag: 'g',
        attrs: {},
        motion: { kind: 'glow', x: x(OUTER.x), y: y(OUTER.y), degrees: 0, seconds: 3.8, delay: 0 },
        children: [
          { tag: 'circle', attrs: { cx: x(OUTER.x), cy: y(OUTER.y), r: round(GLOW_RADIUS * k), fill: `url(#${id}-glow)` } },
          ...HALO.map(([width, opacity]) => strokePath(crescent, '#ffe39a', round(width * k), opacity)),
        ],
      }],
    },
    strokePath(`M ${horn.x} ${-SWING.ropeAbove} V ${horn.y}`, THREAD, 1),
    { tag: 'path', attrs: { 'd': crescent, 'fill': `url(#${id}-moon)`, 'stroke': '#d3a552', 'stroke-width': 1.2, 'stroke-linejoin': 'round' } },
    ...PITS.flatMap(([px, py, r]): Shape[] => [
      { tag: 'circle', attrs: { cx: x(px), cy: y(py), r: round(r * k), fill: '#dcae5a', opacity: 0.42 } },
      strokePath(`M ${x(px - r * 0.7)} ${y(py + r * 0.55)} Q ${x(px)} ${y(py + r * 1.25)} ${x(px + r * 0.7)} ${y(py + r * 0.55)}`, '#fff6d6', 0.8, 0.7),
    ]),
    // The knot of the thread on the horn.
    { tag: 'circle', attrs: { 'cx': horn.x, 'cy': horn.y, 'r': round(1.8 * k), 'fill': THREAD, 'stroke': '#b9974f', 'stroke-width': 0.6 } },
    ...stars,
  ]
}

/**
 * The lower half of the moon, for the see-through hint. The origin is the top left corner of the board box, so
 * the moon is where `moonShapes` will draw it.
 */
export function moonHintShapes(box: BoardBox, window: Size, id: string): Shape[] {
  const { k, x, y } = frame({ ...box, top: 0 }, { width: window.width, height: Number.POSITIVE_INFINITY })
  const cut = RIGHT_HORN.y
  const leftEnd = (circle: { x: number, y: number, r: number }): number => circle.x - Math.sqrt(circle.r ** 2 - (cut - circle.y) ** 2)
  const outer = round(OUTER.r * k)
  const inner = round(INNER.r * k)
  const d = `M ${x(leftEnd(OUTER))} ${y(cut)} A ${outer} ${outer} 0 0 0 ${x(RIGHT_HORN.x)} ${y(cut)} A ${inner} ${inner} 0 0 1 ${x(leftEnd(INNER))} ${y(cut)} Z`
  return [gradients(id), { tag: 'path', attrs: { d, fill: `url(#${id}-moon)` } }]
}
