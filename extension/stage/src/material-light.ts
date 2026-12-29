/**
 * The light on her hair and cloth (PRO-1261): a soft band that slides over the hair as her head turns, a glint
 * on the satin of her bow while she turns, a faint rim on the blue skirt, and the light from behind in the tips
 * of her long hair. The light that is painted in the art stays where it is, and these lie over it.
 *
 * A mesh with light is drawn once with its light in it (see `material-light-view.ts`), so what is in front of the
 * mesh covers the light too. A mesh is picked by its name, and a texel of it by its color. Nothing is
 * blurred: a texel gets light by its own color alone, so lines stay as sharp as they were.
 *
 * The shader and `lightAt` here are the same rule, both from the numbers of `softness.ts`: a test can run the one
 * in place of the other. It does not touch Pixi, WebGL, or the Cubism Core.
 */

import type { PoseId } from './pose'
import type { Tint } from './light'
import { LIMITS } from '../../shared/limits'
import { EVENING_TINT, NIGHT_TINT } from './light'
import type { Pixels } from './hair-paint'
import { SHEEN, SHEEN_COLORS } from './softness'

export type Material = 'hair' | 'bow' | 'skirt'

/** The lights that the preview turns off and on, each on its own. */
export const SHEEN_PARTS = Object.freeze(['hair', 'bow', 'skirt', 'back'] as const)
export type SheenPart = (typeof SHEEN_PARTS)[number]

const HAIR = /^ArtMesh(?:BackHair|FrontHair|_hair_)/
/** The bow at her neck: a bow of its own on the standing front, and the bow tie of the bodice in the other poses. */
const BOW = /^ArtMesh(?:Neckwear|Topwear)(?:[LR]2?)?$/
/** The poses of the air have their skirt in tiles: the rows below the waist, and the lining. */
const SKIRT = /^ArtMesh(?:Bottomwear|_dress_[2-4]_|_lining_)/
/**
 * A mesh with less of its paint in gold than the first is no gold bow (the apron, the collar), and one with less in
 * blue than the second is no part of the blue skirt (the petticoat, the tiers of the apron). Those get no light.
 */
const GOLD_SHARE = 0.3
const BLUE_SHARE = 0.15
/** Paint that shows less than this does not count. */
const SOLID = 160

/** What the pick of the meshes needs of the core model. */
export interface MaterialCore {
  getDrawableCount: () => number
  getDrawableId: (drawable: number) => unknown
  getDrawableVertices: (drawable: number) => Float32Array
  /** From the bottom left corner of the texture. */
  getDrawableVertexUvs: (drawable: number) => Float32Array
  getDrawableVertexIndices: (drawable: number) => Uint16Array
  getDrawableTextureIndices: (drawable: number) => number
  /** How many meshes clip each one. */
  getDrawableMaskCounts?: () => ArrayLike<number>
}

function smooth(from: number, to: number, value: number): number {
  const u = Math.max(0, Math.min(1, (value - from) / (to - from)))
  return u * u * (3 - 2 * u)
}

export type Rgb = readonly [number, number, number]

function lumaOf([r, g, b]: Rgb): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/** How much of each light a color takes, from 0 to 1. */
export function gateOf(material: Material, [r, g, b]: Rgb): number {
  const warmth = r - b
  const hue = (g - b) / Math.max(warmth, 0.001)
  if (material === 'hair')
    return r + 0.004 >= g ? smooth(...SHEEN_COLORS.hairWarmth, warmth) * (1 - smooth(...SHEEN_COLORS.hairHue, hue)) : 0
  if (material === 'bow')
    return smooth(...SHEEN_COLORS.goldWarmth, warmth) * smooth(...SHEEN_COLORS.goldHue, hue)
  return smooth(...SHEEN_COLORS.skirtBlue, -warmth) * (1 - smooth(...SHEEN_COLORS.skirtLuma, lumaOf([r, g, b])))
}

/** The places of the texture that a mesh is looked at: its points, and the middles of its triangles. */
function placesOf(core: MaterialCore, drawable: number): Array<readonly [u: number, v: number]> {
  const uvs = core.getDrawableVertexUvs(drawable)
  const indices = core.getDrawableVertexIndices(drawable)
  const places = Array.from({ length: uvs.length >> 1 }, (_, at) => [uvs[at * 2]!, uvs[at * 2 + 1]!] as const)
  for (let at = 0; at + 2 < indices.length; at += 3) {
    const middle = (axis: 0 | 1): number => (uvs[indices[at]! * 2 + axis]! + uvs[indices[at + 1]! * 2 + axis]! + uvs[indices[at + 2]! * 2 + axis]!) / 3
    places.push([middle(0), middle(1)])
  }
  return places
}

/** Whether enough of the paint of a mesh takes the light of a material. The rest is its darker lines and folds. */
function painted(core: MaterialCore, drawable: number, image: Pixels | undefined, material: Material, share: number): boolean {
  if (!image)
    return false
  let solid = 0
  let taken = 0
  for (const [u, v] of placesOf(core, drawable)) {
    const column = Math.max(0, Math.min(image.width - 1, Math.floor(u * image.width)))
    const row = Math.max(0, Math.min(image.height - 1, Math.floor((1 - v) * image.height)))
    const at = (row * image.width + column) * 4
    if (image.data[at + 3]! < SOLID)
      continue
    solid += 1
    if (gateOf(material, [image.data[at]! / 255, image.data[at + 1]! / 255, image.data[at + 2]! / 255]) > 0.5)
      taken += 1
  }
  return solid > 0 && taken >= solid * share
}

/**
 * The material of each drawable, or `undefined` for one that gets no light. A mesh that another one clips gets
 * none, for the light would not be clipped. It is to be called once, when a model loads.
 *
 * @param images - The textures of the model, in the order of the model. Without them only the hair is found.
 */
export function materialsOf(core: MaterialCore, images: ReadonlyArray<Pixels>): Array<Material | undefined> {
  const clips = core.getDrawableMaskCounts?.()
  return Array.from({ length: core.getDrawableCount() }, (_, drawable) => {
    const id = String(core.getDrawableId(drawable))
    if ((clips?.[drawable] ?? 0) > 0)
      return undefined
    if (HAIR.test(id))
      return 'hair'
    const image = images[core.getDrawableTextureIndices(drawable)]
    if (SKIRT.test(id))
      return painted(core, drawable, image, 'skirt', BLUE_SHARE) ? 'skirt' : undefined
    return BOW.test(id) && painted(core, drawable, image, 'bow', GOLD_SHARE) ? 'bow' : undefined
  })
}

/**
 * The light that a mesh is drawn with in a frame, or `undefined` when it gets none. A bow at rest and a skirt
 * without a rim are drawn as if they had no material.
 */
export function litAs(materials: ReadonlyArray<Material | undefined>, frame: SheenFrame | undefined, drawable: number): Material | undefined {
  const material = materials[drawable]
  if (!frame || !material)
    return undefined
  if (material === 'hair')
    return frame.hair > 0 || frame.back.some(part => part > 0) ? material : undefined
  if (material === 'bow')
    return frame.bowBox && frame.glint.amount > 0 ? material : undefined
  return frame.skirtBox && frame.skirt > 0 ? material : undefined
}

/**
 * The fault report of a failure of the light. The failures of this code say what went wrong, with the log of the
 * compiler; of any other only the kind is sent, as for every fault of the stage.
 */
export function sheenFaultCode(error: unknown): string {
  const what = error instanceof Error ? (error.message.startsWith('sheen-') ? error.message : error.name) : 'unknown'
  return `sheen-failed:${what}`.slice(0, LIMITS.faultChars)
}

/** A box in model units, by its middle and half of its sides. */
export interface Box { x: number, y: number, halfW: number, halfH: number }

/** The box of the points of some meshes as they are now, or `undefined` when there are none. */
export function boxOf(core: Pick<MaterialCore, 'getDrawableVertices'>, drawables: readonly number[]): Box | undefined {
  let left = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (const drawable of drawables) {
    const points = core.getDrawableVertices(drawable)
    for (let i = 0; i + 1 < points.length; i += 2) {
      left = Math.min(left, points[i]!)
      right = Math.max(right, points[i]!)
      low = Math.min(low, points[i + 1]!)
      high = Math.max(high, points[i + 1]!)
    }
  }
  if (!(right > left && high > low))
    return undefined
  return { x: (left + right) / 2, y: (low + high) / 2, halfW: (right - left) / 2, halfH: (high - low) / 2 }
}

/** The middle of the face and its unit, in model units. */
export interface SheenHead { x: number, y: number, unit: number }

/**
 * The head of a model for the light: its face, or, from behind, where no face shows, the place of the face under
 * the headband.
 */
export function sheenHead(face: Box | undefined, headband: Box | undefined): SheenHead | undefined {
  if (face)
    // Seen from a side the face is narrow, and as high as from the front.
    return { x: face.x, y: face.y, unit: Math.max(face.halfW, face.halfH) }
  if (!headband)
    return undefined
  const unit = headband.halfW * 0.85
  return { x: headband.x, y: headband.y + headband.halfH - 1.9 * unit, unit }
}

/** The angles that move the light, in degrees. */
export interface SheenAngles {
  /** The turn of her head to a side, up, and in the plane of the screen, as the parameters of the model say. */
  x: number
  y: number
  z: number
  /** How far the body has turned past the direction of the model. */
  yaw: number
  /** The tilt of the whole figure, above 0 clockwise. */
  lean: number
}

export interface Glint {
  /** From 0, none, to 1. */
  amount: number
  /** Where the glint is across the bow, from -1 to 1. */
  sweep: number
}

/** The glint of the bow: it shows while she turns, and dies away slowly once she stands. */
export function createGlint() {
  let last: number | undefined
  let amount = 0
  let sweep = 0
  return {
    /**
     * @param turn - Which way the bow faces, in degrees. The speed of it gives the strength.
     * @param across - How far it is turned from the direction of the model, in degrees. It places the glint.
     * @param dtMs - Since the frame before.
     */
    step(turn: number, across: number, dtMs: number): Glint {
      // The short way round, so that half a turn is no jump.
      const moved = last === undefined ? 0 : Math.abs(((turn - last) % 360 + 540) % 360 - 180)
      last = turn
      const speed = dtMs > 0 && Number.isFinite(moved) ? moved / dtMs * 1000 : 0
      // The slow motion of standing is no turn, and neither is a jump that no turn makes.
      const want = speed > SHEEN.bow.fullSpeed * 20 ? 0 : smooth(SHEEN.bow.stillSpeed, SHEEN.bow.fullSpeed, speed)
      const tau = want > amount ? SHEEN.bow.riseMs : SHEEN.bow.fallMs
      amount += (want - amount) * (1 - Math.exp(-Math.max(0, dtMs) / tau))
      if (amount < 0.01 && want === 0)
        amount = 0
      sweep = share(across, 25)
      return { amount, sweep }
    },
    reset(): void {
      last = undefined
      amount = 0
    },
  }
}

function lightShares(tint: Readonly<Tint>) {
  const evening = Math.max(0, Math.min(1, (tint.r - tint.b) / (EVENING_TINT.r - EVENING_TINT.b)))
  const night = Math.max(0, Math.min(1, (tint.b - tint.r) / (NIGHT_TINT.b - NIGHT_TINT.r)))
  return { evening, night }
}

/** The color of the light from behind, times its strength, for the color of the hour. */
export function backLight(tint: Readonly<Tint>): [number, number, number] {
  const { evening, night } = lightShares(tint)
  const { day, warm, cool } = SHEEN.back
  const strength = day + (SHEEN.back.evening - day) * evening + (SHEEN.back.night - day) * night
  return [0, 1, 2].map(i => (warm[i]! + (cool[i]! - warm[i]!) * night) * strength) as [number, number, number]
}

/** All that the light of one model is worked out from, in one frame. */
export interface SheenFrame {
  head: SheenHead
  /** The cosine and the sine of the tilt of the band. */
  tilt: readonly [number, number]
  /** How far the band has slid, in head units. */
  slide: readonly [number, number]
  /** The share of the band, of the rim, and of the light from behind. 0 is off. */
  hair: number
  fill: Rgb
  skirt: number
  back: Rgb
  glint: Glint
  /** The bow and the skirt, when the model has them. */
  bowBox: Box | undefined
  skirtBox: Box | undefined
}

export interface SheenState {
  /** Share of all the lights left by the governor, and the yaw of the drawing itself. */
  strength: number
  direction: number
  pose: PoseId
  head: SheenHead
  angles: SheenAngles
  tint: Readonly<Tint>
  glint: Glint
  on: Readonly<Record<SheenPart, boolean>>
  /** With reduced motion the light stays on its place and no glint shows. */
  still: boolean
  bowBox: Box | undefined
  skirtBox: Box | undefined
}

const DEGREE = Math.PI / 180

function share(degrees: number, full: number): number {
  return Math.max(-1, Math.min(1, (Number.isFinite(degrees) ? degrees : 0) / full))
}

/** Match the hair of the drawing to the front, including between the colors of the hour. */
function hairFill({ direction, pose, tint, strength }: SheenState): Rgb {
  const fill = SHEEN.hair.fill[Math.abs(direction)]
  const fixed = SHEEN.hair.poseFill[pose]
  if (fixed)
    return [fixed[0] * strength, fixed[1] * strength, fixed[2] * strength]
  if (!fill)
    return [0, 0, 0]
  const { evening, night } = lightShares(tint)
  const channel = (i: number) => (fill.day[i] * (1 - evening - night) + fill.evening[i] * evening + fill.night[i] * night) * strength
  return [channel(0), channel(1), channel(2)]
}

export function sheenFrame(state: SheenState): SheenFrame {
  const { angles, on, still, strength } = state
  const back = backLight(state.tint)
  const x = still ? 0 : share(angles.x + angles.yaw, 30)
  const y = still ? 0 : share(angles.y, 30)
  // The head tilts clockwise on the screen for a turn of `z` above 0. With `y` up, the band goes against it.
  const tilt = still ? 0 : -(share(angles.z, 30) * 12 + share(angles.lean, 45) * 20) * DEGREE * SHEEN.hair.level
  return {
    head: state.head,
    tilt: [Math.cos(tilt), Math.sin(tilt)],
    // The light stays where it is in the room, so it goes against the turn of the head.
    slide: [-x * SHEEN.hair.slideX, y * SHEEN.hair.slideY],
    hair: on.hair ? strength : 0,
    fill: on.hair ? hairFill(state) : [0, 0, 0],
    skirt: on.skirt ? strength : 0,
    back: on.back ? [back[0] * strength, back[1] * strength, back[2] * strength] : [0, 0, 0],
    glint: on.bow && !still ? { amount: state.glint.amount * strength, sweep: state.glint.sweep } : { amount: 0, sweep: 0 },
    bowBox: state.bowBox,
    skirtBox: state.skirtBox,
  }
}

/** The place of a point in the head, turned back by the tilt of the band. */
function inHead(frame: SheenFrame, x: number, y: number): { x: number, y: number } {
  const dx = (x - frame.head.x) / frame.head.unit
  const dy = (y - frame.head.y) / frame.head.unit
  const [cos, sin] = frame.tilt
  return { x: cos * dx + sin * dy, y: cos * dy - sin * dx }
}

/**
 * The light that a texel of a color gets at a place in model units: what is added to it. It is the same rule as
 * the shader below, for a test and for the numbers of the pull request.
 */
export function lightAt(frame: SheenFrame, material: Material, color: Rgb, x: number, y: number): [number, number, number] {
  const gate = gateOf(material, color)
  const luma = lumaOf(color)
  const add: [number, number, number] = [0, 0, 0]
  if (gate <= 0)
    return add
  const dark = 1 - luma
  if (material === 'hair') {
    const h = SHEEN.hair
    const q = inHead(frame, x, y)
    const along = q.x - frame.slide[0] - h.lightX
    const middle = h.height - h.arc * along * along + frame.slide[1] + h.ragged * Math.sin(q.x * 17)
    const off = (q.y - middle) / h.width
    const long = along / h.span
    const strand = h.gap + (1 - h.gap) * smooth(-0.3, 0.7, 0.6 * Math.sin(q.x * 11 + 1.3) + 0.4 * Math.sin(q.x * 23 + 4.1))
    const band = frame.hair * h.gain * Math.exp(-off * off - long * long * long * long) * strand
    const tips = Math.max(smooth(SHEEN.back.below, SHEEN.back.below + 2, -q.y), 0.8 * smooth(SHEEN.back.outside, SHEEN.back.outside + 1.2, Math.abs(q.x)))
    for (const i of [0, 1, 2] as const)
      add[i] = color[i] * dark * gate * (band * h.color[i] + tips * frame.back[i] + frame.fill[i])
  }
  else if (material === 'bow' && frame.bowBox) {
    const b = SHEEN.bow
    const u = (x - frame.bowBox.x) / frame.bowBox.halfW
    const v = (y - frame.bowBox.y) / frame.bowBox.halfH
    const off = (u * 0.8 + v * 0.6 - frame.glint.sweep * 0.9) / b.width
    // A dark line of the bow gets none, so that it stays as dark as it was.
    const glint = frame.glint.amount * b.gain * Math.exp(-off * off) * smooth(0.3, 0.55, luma)
    for (const i of [0, 1, 2] as const)
      add[i] = (1 - color[i]) * gate * glint * b.color[i]
  }
  else if (material === 'skirt' && frame.skirtBox) {
    const s = SHEEN.skirt
    const rim = frame.skirt * s.gain * smooth(s.from, 1, Math.abs(x - frame.skirtBox.x) / frame.skirtBox.halfW)
    for (const i of [0, 1, 2] as const)
      add[i] = color[i] * dark * gate * rim * s.color[i]
  }
  return add
}

/** The numbers of the materials in the shader. */
export const MATERIAL_CODES: Readonly<Record<Material, number>> = Object.freeze({ hair: 1, bow: 2, skirt: 3 })

function number(value: number): string {
  const text = String(Math.round(value * 100000) / 100000)
  return text.includes('.') || text.includes('e') ? text : `${text}.0`
}

function vector(values: readonly number[]): string {
  return `vec${values.length}(${values.map(number).join(', ')})`
}

function step([from, to]: readonly [number, number], value: string): string {
  return `smoothstep(${number(from)}, ${number(to)}, ${value})`
}

export const SHEEN_VERTEX_SHADER = `
attribute vec2 a_position;
attribute vec2 a_texCoord;
attribute float a_lit;
uniform mat4 u_matrix;
varying vec2 v_uv;
varying vec2 v_at;
varying float v_lit;
void main() {
  gl_Position = u_matrix * vec4(a_position, 0.0, 1.0);
  v_uv = vec2(a_texCoord.x, 1.0 - a_texCoord.y);
  v_at = a_position;
  v_lit = a_lit;
}
`

/**
 * A mesh with light is drawn once, by this shader in place of the one of the library: its color as the library
 * gives it, and the light added to it. So it costs no second draw, what is drawn later covers the light as it
 * covers the mesh, and meshes of one material still go into one batch. It is only for a mesh that no mask clips
 * and that is blended in the normal way.
 *
 * `a_lit` is 0 on a point of clothes that are painted into a hair mesh, which takes no light.
 *
 * `u_amount` is the band, the glint, its place, and the rim. `u_box` is the middle of the bow or the skirt and one
 * over half of its sides. `u_baseColor` is the color of the hour times the opacity, both premultiplied.
 */
export const SHEEN_FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
varying vec2 v_at;
varying float v_lit;
uniform sampler2D u_texture;
uniform float u_kind;
uniform vec4 u_baseColor;
uniform vec4 u_multiplyColor;
uniform vec4 u_screenColor;
uniform vec3 u_head;
uniform vec4 u_turn;
uniform vec4 u_box;
uniform vec4 u_amount;
uniform vec3 u_back;
uniform vec3 u_fill;
void main() {
  vec4 texel = texture2D(u_texture, v_uv);
  vec4 texColor = texel;
  texColor.rgb *= u_multiplyColor.rgb;
  texColor.rgb = texColor.rgb + u_screenColor.rgb * texColor.a - texColor.rgb * u_screenColor.rgb;
  vec3 color = texel.rgb / max(texel.a, 0.004);
  float luma = dot(color, vec3(0.299, 0.587, 0.114));
  float warmth = color.r - color.b;
  float hue = (color.g - color.b) / max(warmth, 0.001);
  vec3 add = vec3(0.0);
  if (u_kind < 1.5) {
    float gate = step(color.g, color.r + 0.004) * ${step(SHEEN_COLORS.hairWarmth, 'warmth')} * (1.0 - ${step(SHEEN_COLORS.hairHue, 'hue')});
    vec2 d = (v_at - u_head.xy) * u_head.z;
    vec2 q = vec2(u_turn.x * d.x + u_turn.y * d.y, u_turn.x * d.y - u_turn.y * d.x);
    float along = q.x - u_turn.z - ${number(SHEEN.hair.lightX)};
    float middle = ${number(SHEEN.hair.height)} - ${number(SHEEN.hair.arc)} * along * along + u_turn.w + ${number(SHEEN.hair.ragged)} * sin(q.x * 17.0);
    float off = (q.y - middle) / ${number(SHEEN.hair.width)};
    float far = along / ${number(SHEEN.hair.span)};
    float strand = ${number(SHEEN.hair.gap)} + ${number(1 - SHEEN.hair.gap)} * smoothstep(-0.3, 0.7, 0.6 * sin(q.x * 11.0 + 1.3) + 0.4 * sin(q.x * 23.0 + 4.1));
    float band = u_amount.x * ${number(SHEEN.hair.gain)} * exp(-off * off - far * far * far * far) * strand;
    float tips = max(smoothstep(${number(SHEEN.back.below)}, ${number(SHEEN.back.below + 2)}, -q.y), 0.8 * smoothstep(${number(SHEEN.back.outside)}, ${number(SHEEN.back.outside + 1.2)}, abs(q.x)));
    add = color * (1.0 - luma) * gate * (band * ${vector(SHEEN.hair.color)} + tips * u_back + u_fill);
  } else if (u_kind < 2.5) {
    float gate = ${step(SHEEN_COLORS.goldWarmth, 'warmth')} * ${step(SHEEN_COLORS.goldHue, 'hue')};
    vec2 b = (v_at - u_box.xy) * u_box.zw;
    float off = (b.x * 0.8 + b.y * 0.6 - u_amount.z * 0.9) / ${number(SHEEN.bow.width)};
    float glint = u_amount.y * ${number(SHEEN.bow.gain)} * exp(-off * off) * smoothstep(0.3, 0.55, luma);
    add = (1.0 - color) * gate * glint * ${vector(SHEEN.bow.color)};
  } else {
    float gate = ${step(SHEEN_COLORS.skirtBlue, '-warmth')} * (1.0 - ${step(SHEEN_COLORS.skirtLuma, 'luma')});
    float rim = u_amount.w * ${number(SHEEN.skirt.gain)} * smoothstep(${number(SHEEN.skirt.from)}, 1.0, abs(v_at.x - u_box.x) * u_box.z);
    add = color * (1.0 - luma) * gate * rim * ${vector(SHEEN.skirt.color)};
  }
  gl_FragColor = texColor * u_baseColor;
  // Premultiplied: no color goes above the cover, or the soft edges of the hair would shine over the desktop.
  gl_FragColor.rgb = min(gl_FragColor.rgb + add * v_lit * texel.a * u_baseColor.rgb, vec3(gl_FragColor.a));
}
`
