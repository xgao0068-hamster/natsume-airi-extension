/**
 * The drawings of the features that the model does not have: mouths, eyes, and the small things on the face.
 * Each one is a set of paths, with no image and no font. The lines follow the art: the colour of its mouth
 * line and of its lashes, never black, thick in the middle and thin at the ends.
 *
 * A drawing is made around the anchor of its piece, in the pixels of the model canvas (2048 x 2800), so it
 * has the size of the art at every size of the window. `drawn-face-layer.ts` says where the anchors are.
 */

/** What the drawings need of a 2D context. */
export type FaceContext = Pick<
  CanvasRenderingContext2D,
  | 'save' | 'restore' | 'translate' | 'scale'
  | 'beginPath' | 'closePath' | 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'bezierCurveTo' | 'arc' | 'ellipse'
  | 'fill' | 'stroke'
  | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap' | 'lineJoin' | 'globalAlpha' | 'createLinearGradient'
>

export const MOUTH_PARTS = ['cat', 'catFang', 'tongue', 'wavy', 'triangle', 'drool'] as const
export type MouthPart = typeof MOUTH_PARTS[number]

export const EYE_PARTS = ['star', 'slit', 'heart', 'scrunch', 'spiral', 'bean', 'teary'] as const
export type EyePart = typeof EYE_PARTS[number]

export const EXTRA_PARTS = ['blush', 'gloom', 'bubble', 'pop'] as const
export type ExtraPart = typeof EXTRA_PARTS[number]

export type FacePartName = MouthPart | EyePart | ExtraPart

/**
 * The mesh of the art that a piece is placed by. `eyeR` is her right eye, on the left of the screen. A piece
 * on an iris goes with the eyeball, and is drawn right over it, under the lids. A piece on a lash goes with the
 * outer end of the upper lashes.
 */
export type AnchorName = 'eyeR' | 'eyeL' | 'irisR' | 'irisL' | 'lashR' | 'lashL' | 'nose' | 'mouth'

/** The line of the lashes, the line of the mouth, and the inside of an open mouth. */
export const LASH = '#3b2027'
export const LIP = '#8a3d3c'
const MOUTH_INSIDE = '#a8454c'
const TONGUE = '#f2949a'
const TONGUE_SHADE = '#d9707a'
const TOOTH = '#fffaf6'
const BLUSH = '#e8707c'
const GLOOM = '#6c6fa6'
const WATER = '#c5e8ff'
const WATER_EDGE = '#6fa9d8'
const GLINT = '#ffffff'
/** The pupil of a cat eye, its soft rim, and the light that comes back from the back of the eye. */
const PUPIL = '#32140b'
const PUPIL_RIM = '#4a2010'
const GLOW = '#ffe98f'
const GLOW_CORE = '#fff4b8'
/** The lashes at their outer end, where the art turns them warmer. */
const LASH_END = '#4d2229'

type Vertex = readonly [number, number]
/** A cubic curve: its start, two controls, and its end. */
type Curve = readonly [Vertex, Vertex, Vertex, Vertex]

const STEPS = 14

function pointOn([a, b, c, d]: Curve, t: number): Vertex {
  const s = 1 - t
  const at = (i: 0 | 1) => s * s * s * a[i] + 3 * s * s * t * b[i] + 3 * s * t * t * c[i] + t * t * t * d[i]
  return [at(0), at(1)]
}

/** The points along curves that go on from each other. */
function flatten(curves: readonly Curve[]): Vertex[] {
  const points: Vertex[] = []
  for (const [index, curve] of curves.entries()) {
    for (let step = index === 0 ? 0 : 1; step <= STEPS; step += 1)
      points.push(pointOn(curve, step / STEPS))
  }
  return points
}

/**
 * A stroke of a brush along the points: `width(u)` is its thickness at the share `u` of its length. It is a
 * filled shape, so the line can swell and taper as a drawn one does.
 */
function brush(ctx: FaceContext, points: readonly Vertex[], width: (u: number) => number, color: string): void {
  const last = points.length - 1
  const sides = points.map((point, index) => {
    const before = points[Math.max(0, index - 1)]!
    const after = points[Math.min(last, index + 1)]!
    const length = Math.hypot(after[0] - before[0], after[1] - before[1]) || 1
    const half = width(index / last) / 2
    const nx = -(after[1] - before[1]) / length * half
    const ny = (after[0] - before[0]) / length * half
    return { left: [point[0] + nx, point[1] + ny] as const, right: [point[0] - nx, point[1] - ny] as const }
  })
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(sides[0]!.left[0], sides[0]!.left[1])
  for (const { left } of sides.slice(1))
    ctx.lineTo(left[0], left[1])
  for (const { right } of [...sides].reverse())
    ctx.lineTo(right[0], right[1])
  ctx.closePath()
  ctx.fill()
  // The ends are round.
  for (const u of [0, 1]) {
    const [x, y] = points[u * last]!
    ctx.beginPath()
    ctx.arc(x, y, width(u) / 2, 0, Math.PI * 2)
    ctx.fill()
  }
}

/** Thin at both ends and `most` in the middle. */
function swell(most: number, least = most * 0.35): (u: number) => number {
  return u => least + (most - least) * Math.sin(Math.PI * Math.max(0, Math.min(1, u))) ** 0.7
}

function path(ctx: FaceContext, curves: readonly Curve[]): void {
  ctx.beginPath()
  ctx.moveTo(curves[0]![0][0], curves[0]![0][1])
  for (const [, b, c, d] of curves)
    ctx.bezierCurveTo(b[0], b[1], c[0], c[1], d[0], d[1])
}

function fillShape(ctx: FaceContext, color: string, curves: readonly Curve[]): void {
  path(ctx, curves)
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
}

function dot(ctx: FaceContext, color: string, x: number, y: number, rx: number, ry = rx): void {
  ctx.beginPath()
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

function shade(ctx: FaceContext, alpha: number, draw: () => void): void {
  ctx.save()
  ctx.globalAlpha *= alpha
  draw()
  ctx.restore()
}

// ---------------------------------------------------------------------------
// Mouths. The origin is the middle of the closed mouth of the art.
// ---------------------------------------------------------------------------

/**
 * The cat mouths and the tongue are drawn this much larger, so that they read at the size that she has on the
 * screen, and no larger: a cat mouth that is wide and heavy looks like a sticker (PRO-1347). Their lines are
 * given thinner here, and come out about as thick as those of the other mouths.
 */
const LARGE = 1.15
const LARGE_MOUTHS: ReadonlySet<string> = new Set<MouthPart>(['cat', 'catFang', 'tongue'])

/** The two bows of a cat mouth, from left to right. */
const OMEGA: readonly [Curve, Curve] = [
  [[-46, -9], [-44, 17], [-8, 19], [0, -5]],
  [[0, -5], [8, 19], [44, 17], [46, -9]],
]

function omega(ctx: FaceContext): void {
  for (const bow of OMEGA)
    brush(ctx, flatten([bow]), swell(6.4, 2.8), LIP)
}

const MOUTHS: Readonly<Record<MouthPart, (ctx: FaceContext) => void>> = {
  cat: omega,
  catFang(ctx) {
    const lower: Curve = [[31, 7], [27, 56], [-27, 56], [-31, 7]]
    fillShape(ctx, MOUTH_INSIDE, [...OMEGA.map((bow, index): Curve => index === 0
      ? [[-31, 7], [-22, 17], [-7, 11], [0, -5]]
      : [[0, -5], [7, 11], [22, 17], [31, 7]]), lower])
    fillShape(ctx, TONGUE, [
      [[-18, 36], [-9, 22], [9, 22], [18, 36]],
      [[18, 36], [8, 47], [-8, 47], [-18, 36]],
    ])
    // The one small fang.
    fillShape(ctx, TOOTH, [
      [[-27, 10], [-23, 14], [-17, 14], [-11, 11]],
      [[-11, 11], [-13, 17], [-16, 24], [-19, 27]],
      [[-19, 27], [-22, 22], [-26, 15], [-27, 10]],
    ])
    brush(ctx, flatten([lower]), swell(5, 2.8), LIP)
    omega(ctx)
  },
  // A smile that turns up, and the tongue out from under it, to one side.
  tongue(ctx) {
    const tongue: Curve[] = [
      [[-7, 3], [-10, 25], [0, 45], [16, 45]],
      [[16, 45], [32, 45], [33, 22], [27, -2]],
    ]
    fillShape(ctx, TONGUE, tongue)
    for (const side of tongue)
      brush(ctx, flatten([side]), swell(4, 2.8), LIP)
    brush(ctx, flatten([[[10, 9], [11, 18], [12, 26], [14, 34]]]), swell(3.5, 1), TONGUE_SHADE)
    brush(ctx, flatten([[[-46, -15], [-27, 10], [21, 13], [47, -19]]]), swell(6.8, 2.8), LIP)
  },
  wavy(ctx) {
    brush(ctx, flatten([
      [[-55, 6], [-46, -11], [-35, -11], [-27, 1]],
      [[-27, 1], [-19, 14], [-8, 14], [0, 2]],
      [[0, 2], [8, -11], [19, -11], [27, 1]],
      [[27, 1], [35, 14], [46, 13], [55, -3]],
    ]), swell(8, 3.5), LIP)
  },
  triangle(ctx) {
    const sides: Curve[] = [
      [[0, -11], [8, -4], [18, 12], [22, 21]],
      [[22, 21], [12, 25], [-12, 25], [-22, 21]],
      [[-22, 21], [-18, 12], [-8, -4], [0, -11]],
    ]
    fillShape(ctx, MOUTH_INSIDE, sides)
    for (const side of sides)
      brush(ctx, flatten([side]), swell(7, 4.5), LIP)
  },
  drool(ctx) {
    const lower: Curve = [[34, -2], [26, 38], [-26, 38], [-34, -2]]
    fillShape(ctx, MOUTH_INSIDE, [[[-34, -2], [-14, 7], [14, 7], [34, -2]], lower])
    fillShape(ctx, TONGUE, [
      [[-18, 21], [-8, 11], [8, 11], [18, 21]],
      [[18, 21], [8, 30], [-8, 30], [-18, 21]],
    ])
    brush(ctx, flatten([[[-37, -4], [-14, 7], [14, 7], [37, -4]]]), swell(8, 3), LIP)
    brush(ctx, flatten([lower]), swell(6, 3), LIP)
    // The drop from the corner.
    const drop: Curve[] = [
      [[27, 8], [31, 27], [42, 40], [42, 52]],
      [[42, 52], [42, 68], [17, 68], [18, 51]],
      [[18, 51], [19, 40], [22, 25], [20, 11]],
    ]
    shade(ctx, 0.9, () => fillShape(ctx, WATER, drop))
    for (const side of drop)
      brush(ctx, flatten([side]), swell(4.5, 2.5), WATER_EDGE)
    dot(ctx, GLINT, 26, 51, 4, 7)
  },
}

// ---------------------------------------------------------------------------
// Eyes. The origin is the middle of one eye; `side` is -1 on the left of the screen and 1 on the right.
// ---------------------------------------------------------------------------

function starCurves(radius: number, inner: number): Vertex[] {
  return Array.from({ length: 10 }, (_, index) => {
    const angle = -Math.PI / 2 + index * Math.PI / 5
    const reach = index % 2 === 0 ? radius : inner
    return [Math.cos(angle) * reach, Math.sin(angle) * reach] as const
  })
}

/** A small glint with four points. */
function sparkle(ctx: FaceContext, x: number, y: number, radius: number): void {
  polygon(ctx, GLINT, Array.from({ length: 8 }, (_, index) => {
    const angle = index * Math.PI / 4
    const reach = index % 2 === 0 ? radius : radius * 0.3
    return [x + Math.cos(angle) * reach, y + Math.sin(angle) * reach] as const
  }))
}

function polygon(ctx: FaceContext, color: string, points: readonly Vertex[]): void {
  ctx.beginPath()
  ctx.moveTo(points[0]![0], points[0]![1])
  for (const [x, y] of points.slice(1))
    ctx.lineTo(x, y)
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
}

/** A closed outline with a line of the same thickness all round. */
function rim(ctx: FaceContext, points: readonly Vertex[], width: number, color: string): void {
  for (const [index, from] of points.entries())
    brush(ctx, [from, points[(index + 1) % points.length]!], () => width, color)
}

const HEART: readonly Curve[] = [
  [[0, 56], [-44, 30], [-72, 2], [-68, -26]],
  [[-68, -26], [-64, -58], [-16, -66], [0, -30]],
  [[0, -30], [16, -66], [64, -58], [68, -26]],
  [[68, -26], [72, 2], [44, 30], [0, 56]],
]

/** How large a heart eye is, of the drawing above. */
const HEART_SCALE = 0.85

/** The turns of a dizzy eye, and how long one takes. */
const SPIRAL_TURNS = 2.75
export const SPIRAL_PERIOD_MS = 1100

/**
 * The painted iris of the art has a round pupil in its middle. These are the middle of that pupil from the
 * middle of the iris, and the small glint of the art that lies close to it, for each side.
 */
const PAINTED_PUPIL: Readonly<Record<-1 | 1, { at: Vertex, glint: Vertex }>> = Object.freeze({
  [-1]: { at: [7.5, -4], glint: [-19, -12.5] },
  [1]: { at: [-3, -4], glint: [-25, -14] },
})
/** The colors of the iris beside the pupil, from above to below. They cover the painted pupil. */
const IRIS_BESIDE: ReadonlyArray<readonly [number, string]> = [
  [-38, '#4a2b1c'],
  [-18, '#4f301c'],
  [-4, '#6a4a2c'],
  [6, '#94773f'],
  [16, '#c2a154'],
  [34, '#dcbe6c'],
]

/**
 * The half outline of the pupil of a cat, a spindle from the top to the bottom. `round` is from 0, the thin
 * slit with sharp ends, to 1, nearly the round pupil.
 */
export function pupilShape(round: number): { width: number, height: number, curves: [Curve, Curve] } {
  const between = (slit: number, full: number) => slit + (full - slit) * Math.max(0, Math.min(1, round))
  const width = between(17, 27)
  const height = between(54, 32)
  // How near the ends the controls stand: near the middle the ends are sharp.
  const pull = height * between(0.5, 1)
  const reach = width / 0.75
  return {
    width,
    height,
    curves: [
      [[0, -height], [reach, -pull], [reach, pull], [0, height]],
      [[0, height], [-reach, pull], [-reach, -pull], [0, -height]],
    ],
  }
}

/**
 * The open eye of a cat, inside the iris of the art, which stays. Its origin is the middle of the painted
 * pupil. The pupil of the art is covered with the colors of the iris, and the slit is drawn in its place.
 */
function slit(ctx: FaceContext, side: -1 | 1, round: number): void {
  const [top, bottom] = [IRIS_BESIDE[0]![0], IRIS_BESIDE.at(-1)![0]]
  const paint = ctx.createLinearGradient(0, top, 0, bottom)
  for (const [y, color] of IRIS_BESIDE)
    paint.addColorStop((y - top) / (bottom - top), color)
  // Soft at its edge, so that no border shows on the iris.
  for (const [rx, ry, alpha] of [[33, 39, 0.3], [30, 36, 0.6], [27, 33, 1]] as const) {
    shade(ctx, alpha, () => {
      ctx.beginPath()
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2)
      ctx.fillStyle = paint
      ctx.fill()
    })
  }
  shade(ctx, 0.42, () => dot(ctx, GLOW, 0, 37, 32, 16))
  shade(ctx, 0.55, () => dot(ctx, GLOW_CORE, 0, 43, 21, 9))
  const { width, height, curves } = pupilShape(round)
  shade(ctx, 0.4, () => {
    ctx.save()
    ctx.scale((width + 3) / width, (height + 2) / height)
    fillShape(ctx, PUPIL_RIM, curves)
    ctx.restore()
  })
  fillShape(ctx, PUPIL, curves)
  const { at, glint } = PAINTED_PUPIL[side]
  dot(ctx, GLINT, glint[0] - at[0], glint[1] - at[1], 4.5)
}

/**
 * The point of the upper lashes of a cat, up and out from their outer end. The origin is that end of the lashes
 * of the art. It is a stroke that starts inside the lashes and tapers, and it stands more up than out, because
 * the side locks of her hair hang just past the corners. The two ends are at different heights in the art.
 */
function wing(ctx: FaceContext, side: -1 | 1): void {
  const curve: Curve = side < 0
    ? [[46, -27], [32, -31], [20, -37], [13, -54]]
    : [[-47, -25], [-33, -28], [-21, -35], [-15, -54]]
  brush(ctx, flatten([curve]), u => 1.5 + 13 * (1 - u), LASH_END)
}

const EYES: Readonly<Record<Exclude<EyePart, 'slit'>, (ctx: FaceContext, side: -1 | 1, ms: number) => void>> = {
  // Inside the iris of the art, which stays: its origin is the middle of the iris.
  star(ctx) {
    const outer = starCurves(40, 19)
    polygon(ctx, '#fff3a0', outer)
    polygon(ctx, '#fffbe0', starCurves(21, 10))
    rim(ctx, outer, 4, '#a8621c')
    dot(ctx, GLINT, -7, -6, 6)
    sparkle(ctx, -36, -29, 9)
    sparkle(ctx, 38, 27, 7)
  },
  heart(ctx) {
    ctx.scale(HEART_SCALE, HEART_SCALE)
    fillShape(ctx, '#ff5d85', HEART)
    shade(ctx, 0.55, () => fillShape(ctx, '#ff9ab3', [
      [[0, 40], [-28, 22], [-50, 2], [-48, -18]],
      [[-48, -18], [-20, -2], [20, -2], [48, -18]],
      [[48, -18], [50, 2], [28, 22], [0, 40]],
    ]))
    brush(ctx, flatten(HEART), () => 6, '#a52a4c')
    dot(ctx, GLINT, -34, -28, 14, 11)
    dot(ctx, GLINT, -12, -10, 5)
  },
  scrunch(ctx, side) {
    // `>` on the left of the screen and `<` on the right.
    const at = (x: number, y: number): Vertex => [-side * x, y]
    brush(ctx, flatten([[at(-72, -46), at(-34, -28), at(14, -10), at(54, 3)]]), u => 7 + 16 * u ** 0.8, LASH)
    brush(ctx, flatten([[at(54, 3), at(12, 13), at(-32, 28), at(-70, 43)]]), u => 7 + 14 * (1 - u) ** 0.8, LASH)
  },
  spiral(ctx, side, ms) {
    // Each eye turns toward the nose.
    const phase = -side * 2 * Math.PI * (ms / SPIRAL_PERIOD_MS)
    const points = Array.from({ length: 97 }, (_, index) => {
      const u = index / 96
      const angle = -side * u * SPIRAL_TURNS * 2 * Math.PI + phase
      const reach = 5 + 63 * u
      return [Math.cos(angle) * reach, Math.sin(angle) * reach * 0.94] as const
    })
    brush(ctx, points, u => 8 + 6 * Math.sin(Math.PI * u), LASH)
  },
  bean(ctx) {
    dot(ctx, LASH, 0, 4, 23, 30)
    dot(ctx, GLINT, -8, -8, 6, 8)
  },
  // Over the eyes of the art: large glints that tremble, the water at the lower lid, and a bead at the corner.
  teary(ctx, side, ms) {
    const x = 2.6 * Math.sin(ms / 95)
    const y = 1.8 * Math.sin(ms / 130 + 1)
    shade(ctx, 0.62, () => fillShape(ctx, WATER, [
      [[-62, 30], [-34, 50], [34, 50], [62, 30]],
      [[62, 30], [44, 82], [-44, 82], [-62, 30]],
    ]))
    brush(ctx, flatten([[[-58, 48], [-30, 68], [30, 68], [58, 48]]]), swell(6, 1.5), GLINT)
    dot(ctx, GLINT, -24 + x, -13 + y, 22, 25)
    dot(ctx, GLINT, 25 - x, 24 - y, 11, 12)
    dot(ctx, GLINT, 4 + x, 39 + y, 5)
    const bead = side * 78
    const drop: Curve[] = [
      [[bead, 26], [bead + 3, 44], [bead + 19, 52 + y], [bead + 19, 65 + y]],
      [[bead + 19, 65 + y], [bead + 19, 89 + y], [bead - 19, 89 + y], [bead - 19, 65 + y]],
      [[bead - 19, 65 + y], [bead - 19, 52 + y], [bead - 3, 44], [bead, 26]],
    ]
    fillShape(ctx, WATER, drop)
    for (const curve of drop)
      brush(ctx, flatten([curve]), swell(5, 3), WATER_EDGE)
    dot(ctx, GLINT, bead - 7, 63 + y, 5, 8)
  },
}

// ---------------------------------------------------------------------------
// The small things on the face
// ---------------------------------------------------------------------------

/** Three slanted lines on a soft patch, faint. The origin is the middle of one cheek. */
function blush(ctx: FaceContext): void {
  shade(ctx, 0.09, () => dot(ctx, BLUSH, 0, 0, 62, 27))
  shade(ctx, 0.05, () => dot(ctx, BLUSH, 0, 0, 78, 36))
  shade(ctx, 0.5, () => {
    for (const x of [-31, 0, 31])
      brush(ctx, flatten([[[x + 10, -17], [x + 4, -6], [x - 4, 6], [x - 11, 17]]]), swell(5, 1.5), BLUSH)
  })
}

/** The blue lines of dread over one side of the face. The origin is the middle of the eye on that side. */
function gloom(ctx: FaceContext): void {
  const lines = [[-98, -205, -6], [-66, -238, 24], [-34, -252, -38], [-2, -262, 30], [30, -256, -44], [62, -246, 10], [94, -228, -52]] as const
  // A thin wash behind each line, which fades at both ends, and the line in it.
  for (const [width, alpha] of [[38, 0.07], [22, 0.08]] as const) {
    shade(ctx, alpha, () => {
      for (const [x, top, bottom] of lines)
        brush(ctx, [[x, top], [x, (top + bottom) / 2], [x, bottom]], swell(width, 2), GLOOM)
    })
  }
  shade(ctx, 0.7, () => {
    for (const [x, top, bottom] of lines)
      brush(ctx, [[x, top], [x, (top + bottom) / 2], [x, bottom]], u => 8 * (1 - u) + 2, GLOOM)
  })
}

/** The period of the breath of her doze, which the bubble goes with. */
export const BUBBLE_PERIOD_MS = 5600
const BUBBLE_SMALL = 24
const BUBBLE_LARGE = 54

/** The way from the nostril to the middle of the bubble, for one unit of its radius. */
const BUBBLE_AT: Vertex = [0.98, 0.2]

/** The radius of the nose bubble at a time. */
export function bubbleRadius(ms: number): number {
  return BUBBLE_SMALL + (BUBBLE_LARGE - BUBBLE_SMALL) * (0.5 - 0.5 * Math.cos(2 * Math.PI * ms / BUBBLE_PERIOD_MS))
}

/** Where the bubble hangs, from the anchor of the nose. */
const NOSTRIL: Vertex = [12, 4]

function bubble(ctx: FaceContext, ms: number): void {
  const radius = bubbleRadius(ms)
  // Out to the side, and not down over her mouth.
  const x = NOSTRIL[0] + radius * BUBBLE_AT[0]
  const y = NOSTRIL[1] + radius * BUBBLE_AT[1]
  shade(ctx, 0.5, () => dot(ctx, WATER, x, y, radius))
  const ring = Array.from({ length: 49 }, (_, index) => {
    const angle = index / 48 * Math.PI * 2 - 2.5
    return [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius] as const
  })
  brush(ctx, ring, () => 4.5, WATER_EDGE)
  brush(ctx, [NOSTRIL, [x - radius * BUBBLE_AT[0], y - radius * BUBBLE_AT[1]]], () => 5, WATER_EDGE)
  brush(ctx, flatten([[[x - radius * 0.66, y - radius * 0.08], [x - radius * 0.64, y - radius * 0.45], [x - radius * 0.4, y - radius * 0.66], [x - radius * 0.08, y - radius * 0.68]]]), swell(radius * 0.16, 2), GLINT)
  dot(ctx, GLINT, x + radius * 0.45, y + radius * 0.42, radius * 0.09)
}

/** The bubble bursts: short lines fly off and fade. `ms` counts from the burst. */
export const POP_MS = 220

function pop(ctx: FaceContext, ms: number): void {
  const u = Math.max(0, Math.min(1, ms / POP_MS))
  const x = NOSTRIL[0] + 40
  const y = NOSTRIL[1] + 9
  shade(ctx, 1 - u * u, () => {
    for (let index = 0; index < 7; index += 1) {
      const angle = index / 7 * Math.PI * 2 + 0.3
      const from = 24 + 30 * u
      const to = from + 24 * (1 - u * 0.6)
      brush(ctx, [[x + Math.cos(angle) * from, y + Math.sin(angle) * from], [x + Math.cos(angle) * to, y + Math.sin(angle) * to]], () => 6, WATER_EDGE)
      dot(ctx, WATER, x + Math.cos(angle + 0.45) * (to + 4), y + Math.sin(angle + 0.45) * (to + 4), 5)
    }
  })
}

// ---------------------------------------------------------------------------
// The pieces
// ---------------------------------------------------------------------------

/** One picture: it has its own box and place. */
export interface FacePiece {
  part: FacePartName
  anchor: AnchorName
  /** The middle of the box of the drawing, from the anchor. */
  at: Vertex
  /** The half width and half height of that box. */
  half: Vertex
  /** The point that the piece grows and shrinks about, from the anchor. */
  pivot: Vertex
  /** The picture changes with time. */
  animated: boolean
  /** Draws around `at` as the origin. `round` is how round the pupil of a cat eye is, from 0 to 1. */
  draw: (ctx: FaceContext, ms: number, round?: number) => void
}

/** The middle of an eye of the art from the anchor of that eye. */
export const EYE_CENTER = Object.freeze({ eyeR: [27, -43] as Vertex, eyeL: [-23, -43] as Vertex })

const EYE_SIDES = [['eyeR', -1], ['eyeL', 1]] as const
const IRIS_SIDES = [['irisR', -1], ['irisL', 1]] as const
const LASH_SIDES = [['lashR', -1], ['lashL', 1]] as const
const ANIMATED: ReadonlySet<FacePartName> = new Set<FacePartName>(['spiral', 'teary', 'bubble', 'pop'])

function piece(part: FacePartName, anchor: AnchorName, at: Vertex, half: Vertex, draw: FacePiece['draw'], pivot: Vertex = at): FacePiece {
  return { part, anchor, at, half, pivot, animated: ANIMATED.has(part), draw }
}

/** The pieces that a part is made of: one for a mouth, one for each eye, and so on. */
export function piecesOf(part: FacePartName): FacePiece[] {
  // A mouth and the bubble are drawn around the anchor, and their box is around another point.
  if ((MOUTH_PARTS as readonly string[]).includes(part)) {
    const size = LARGE_MOUTHS.has(part) ? LARGE : 1
    return [piece(part, 'mouth', [0, 16 * size], [68 * size, 62 * size], (ctx) => {
      ctx.translate(0, -16 * size)
      ctx.scale(size, size)
      MOUTHS[part as MouthPart](ctx)
    }, [0, 0])]
  }
  if (part === 'star')
    return IRIS_SIDES.map(([anchor, side]) => piece(part, anchor, [0, 6], [62, 62], (ctx, ms) => EYES.star(ctx, side, ms)))
  if (part === 'slit') {
    return [
      ...IRIS_SIDES.map(([anchor, side]) => piece(part, anchor, PAINTED_PUPIL[side].at, [42, 58], (ctx, _ms, round = 0) => slit(ctx, side, round))),
      ...LASH_SIDES.map(([anchor, side]) => piece(part, anchor, [0, 0], [56, 56], ctx => wing(ctx, side), [0, 0])),
    ]
  }
  if ((EYE_PARTS as readonly string[]).includes(part))
    return EYE_SIDES.map(([anchor, side]) => piece(part, anchor, EYE_CENTER[anchor], [108, 100], (ctx, ms) => EYES[part as Exclude<EyePart, 'slit'>](ctx, side, ms)))
  if (part === 'blush')
    return EYE_SIDES.map(([anchor, side]) => piece(part, anchor, [EYE_CENTER[anchor][0] + side * 30, EYE_CENTER[anchor][1] + 108], [84, 40], ctx => blush(ctx)))
  if (part === 'gloom')
    return [piece(part, 'eyeR', EYE_CENTER.eyeR, [140, 270], ctx => gloom(ctx))]
  if (part === 'bubble')
    return [piece(part, 'nose', [NOSTRIL[0] + 56, NOSTRIL[1] + 12], [68, 68], (ctx, ms) => {
      ctx.translate(-NOSTRIL[0] - 56, -NOSTRIL[1] - 12)
      bubble(ctx, ms)
    }, NOSTRIL)]
  return [piece(part, 'nose', [NOSTRIL[0] + 40, NOSTRIL[1] + 9], [92, 92], (ctx, ms) => {
    ctx.translate(-NOSTRIL[0] - 40, -NOSTRIL[1] - 9)
    pop(ctx, ms)
  })]
}
