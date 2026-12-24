/**
 * What the day seat has on top of the wooden swing: two thin vines around each rope with leaves and small
 * flowers, and a soft cushion with a white frill on the board.
 *
 * Every place is fixed data. Sizes are for a board that is `GARLAND_BOARD` wide, and they grow with the board.
 */
import type { BoardBox, Shape } from './seat-hint'

import { ropePlaces, round, strokePath, SWING } from './seat-hint'

/** The width of the board that the sizes are drawn for. */
export const GARLAND_BOARD = 160

const LEAF_COLORS = ['#7f9d6b', '#93ad7c', '#6f8f60'] as const
const WHITE = '#ffffff'
const PINK = '#fbe6ec'

/** A leaf: its height as a share of the rope, the step off the rope, the angle, the length, and the color. */
type Leaf = readonly [at: number, dx: number, angle: number, length: number, color: number]
/** A flower: its height as a share of the rope, the step off the rope, the radius, and the petals. */
type Flower = readonly [at: number, dx: number, radius: number, petals: string]

const LEAVES: readonly [left: readonly Leaf[], right: readonly Leaf[]] = [
  [
    [0.03, -1, 160, 7, 0], [0.09, 1, -25, 9.5, 1], [0.12, -1, 205, 6.5, 2], [0.21, 1, 20, 8, 0],
    [0.3, -2, 160, 10, 2], [0.33, 2, -30, 7, 1], [0.36, -1, 200, 8, 0], [0.47, 1, 25, 9, 2],
    [0.56, -1, 155, 6.5, 1], [0.6, 2, -20, 10, 0], [0.71, -2, 210, 9, 1], [0.75, 1, 15, 7, 2],
    [0.79, -1, 165, 8.5, 0], [0.9, 1, -25, 7.5, 1], [0.95, -1, 200, 9, 2],
  ],
  [
    [0.05, 1, 20, 9, 2], [0.08, -1, 200, 7, 0], [0.17, 2, -30, 6.5, 1], [0.24, -1, 160, 9.5, 2],
    [0.28, 1, 25, 8, 0], [0.4, -1, 205, 7, 1], [0.44, 2, -20, 10, 2], [0.53, -2, 160, 8, 0],
    [0.64, 1, 30, 7.5, 1], [0.67, -1, 195, 10, 2], [0.7, 2, -25, 8, 0], [0.83, -1, 155, 6.5, 1],
    [0.88, 1, 20, 9, 2], [0.97, -1, 200, 7, 0],
  ],
]

const FLOWERS: readonly [left: readonly Flower[], right: readonly Flower[]] = [
  [[0.07, 2, 6, WHITE], [0.25, -3, 5, PINK], [0.42, 3, 6.5, WHITE], [0.66, -2, 5.5, PINK], [0.85, 2, 6, WHITE]],
  [[0.11, -2, 6.5, PINK], [0.34, 3, 5.2, WHITE], [0.59, -3, 6, WHITE], [0.77, 2, 6.5, PINK]],
]

/** The parts of one vine that sway on their own: the share of the rope where each begins, and its motion. */
const BUNCHES = [
  { from: 0, degrees: 1.4, seconds: 5.2, delay: -1.3 },
  { from: 0.25, degrees: 1.9, seconds: 6.1, delay: -4 },
  { from: 0.5, degrees: 1.2, seconds: 4.6, delay: -2.2 },
  { from: 0.75, degrees: 1.7, seconds: 6.8, delay: -5.1 },
] as const

/** One strand of a vine around the rope at `x`. `side` is the side that it goes to first. */
function strand(x: number, side: number, bottom: number, k: number): string {
  const step = 20 * k
  let d = `M ${round(x)} ${-SWING.ropeAbove}`
  let turn = side
  for (let y = -SWING.ropeAbove; y < bottom; y += step) {
    const end = Math.min(bottom, y + step)
    d += ` Q ${round(x + turn * 6 * k)} ${round((y + end) / 2)} ${round(x)} ${round(end)}`
    turn = -turn
  }
  return d
}

function leaf(x: number, y: number, angle: number, length: number, color: string): Shape[] {
  const turn = angle * Math.PI / 180
  const at = (along: number, across: number): string =>
    `${round(x + along * Math.cos(turn) - across * Math.sin(turn))} ${round(y + along * Math.sin(turn) + across * Math.cos(turn))}`
  return [
    { tag: 'path', attrs: { d: `M ${at(0, 0)} Q ${at(length / 2, -length * 0.42)} ${at(length, 0)} Q ${at(length / 2, length * 0.42)} ${at(0, 0)} Z`, fill: color } },
    strokePath(`M ${at(length * 0.12, 0)} L ${at(length * 0.82, 0)}`, '#5c7a4c', 0.5),
  ]
}

/** A flower with five petals. */
function flower(x: number, y: number, radius: number, petals: string): Shape[] {
  const shapes: Shape[] = []
  for (let i = 0; i < 5; i++) {
    const turn = i * 72 * Math.PI / 180
    const cx = round(x + Math.cos(turn) * radius * 0.62)
    const cy = round(y + Math.sin(turn) * radius * 0.62)
    shapes.push({
      tag: 'ellipse',
      attrs: { cx, cy, 'rx': round(radius * 0.56), 'ry': round(radius * 0.42), 'transform': `rotate(${i * 72} ${cx} ${cy})`, 'fill': petals, 'stroke': '#d9c7d2', 'stroke-width': 0.3 },
    })
  }
  shapes.push({ tag: 'circle', attrs: { cx: round(x), cy: round(y), r: round(radius * 0.3), fill: '#e6b64a' } })
  return shapes
}

/** The two vines, from above the window down to the board. */
export function vineShapes(box: BoardBox): Shape[] {
  const k = box.width / GARLAND_BOARD
  const shapes: Shape[] = []
  ropePlaces(box.width).forEach((x, side) => {
    shapes.push(
      strokePath(strand(x, 1, box.top, k), '#6d8a58', round(1.3 * k)),
      strokePath(strand(x, -1, box.top, k), '#88a46d', round(0.9 * k)),
    )
    BUNCHES.forEach((bunch, index) => {
      const to = BUNCHES[index + 1]?.from ?? 1
      const inBunch = (at: number): boolean => at >= bunch.from && at < to
      const children = [
        ...LEAVES[side]!.filter(([at]) => inBunch(at))
          .flatMap(([at, dx, angle, length, color]) => leaf(x + dx * k, at * box.top, angle, length * k, LEAF_COLORS[color]!)),
        ...FLOWERS[side]!.filter(([at]) => inBunch(at))
          .flatMap(([at, dx, radius, petals]) => flower(x + dx * k, at * box.top, radius * k, petals)),
      ]
      shapes.push({
        tag: 'g',
        attrs: {},
        children,
        motion: { kind: 'sway', x, y: round(bunch.from * box.top), degrees: bunch.degrees, seconds: bunch.seconds, delay: bunch.delay - side * 1.7 },
      })
    })
  })
  return shapes
}

/** The widths of the folds of the frill, left to right, and how far each one hangs. They are uneven, like cloth. */
const FOLDS: ReadonlyArray<readonly [width: number, drop: number]> = [
  [9, 6], [13, 7.4], [8, 5.6], [11, 6.8], [15, 7.8], [9, 6.2], [11, 7],
  [8, 5.4], [14, 7.6], [12, 6.4], [9, 6], [14, 7.2], [10, 6.2],
]

/** A thin cushion on the board, with a frill along its front edge. */
export function cushionShapes(box: BoardBox): Shape[] {
  const k = box.width / GARLAND_BOARD
  const top = box.top
  const x = (value: number): number => round(value * k)
  const y = (value: number): number => round(top + value * k)
  const left = 6
  const right = 154
  /** The front edge of the cushion, which sags a little in the middle. */
  const edge = (at: number): number => {
    const share = (at - left) / (right - left)
    return 1 + 4 * share * (1 - share) * 2
  }

  const total = FOLDS.reduce((sum, [width]) => sum + width, 0)
  let at = left
  const folds = FOLDS.map(([width, drop]) => {
    const from = at
    at += width * (right - left) / total
    return { from, to: at, drop }
  })

  let frill = `M ${x(left)} ${y(1)} Q ${x((left + right) / 2)} ${y(5)} ${x(right)} ${y(1)} L ${x(right + 1)} ${y(5)}`
  for (const fold of [...folds].reverse()) {
    const middle = (fold.from + fold.to) / 2
    frill += ` Q ${x(middle)} ${y(edge(middle) + fold.drop + 2.6)} ${x(fold.from)} ${y(edge(fold.from) + fold.drop - 1)}`
  }
  frill += ' Z'

  return [
    { tag: 'path', attrs: { 'd': `M ${x(left)} ${y(1)} Q ${x(2)} ${y(-9)} ${x(18)} ${y(-9)} H ${x(142)} Q ${x(158)} ${y(-9)} ${x(right)} ${y(1)} Q ${x(80)} ${y(5)} ${x(left)} ${y(1)} Z`, 'fill': '#efe4f3', 'stroke': '#cdbbd8', 'stroke-width': 0.8 } },
    { tag: 'path', attrs: { 'd': frill, 'fill': WHITE, 'stroke': '#c3b0d4', 'stroke-width': 0.8, 'stroke-linejoin': 'round' } },
    // The creases between the folds, and the seam that gathers them.
    ...folds.slice(1).map(fold => strokePath(`M ${x(fold.from)} ${y(edge(fold.from) + 1)} Q ${x(fold.from + 0.8)} ${y(edge(fold.from) + 2.5)} ${x(fold.from)} ${y(edge(fold.from) + fold.drop - 1.4)}`, '#c6b4d6', 0.9)),
    strokePath(`M ${x(left + 1)} ${y(2.2)} Q ${x((left + right) / 2)} ${y(6)} ${x(right - 1)} ${y(2.2)}`, '#d8cbe2', 0.7),
  ]
}
