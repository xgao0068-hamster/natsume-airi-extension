/**
 * The light on her hair and cloth (PRO-1261): which meshes and colors get it, on the ids of her own models and
 * the pictures of her own textures, and what it does to the lines of the art.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { LIMITS } from '../../shared/limits'
import { readTexture } from './fixtures/read-png'
import { texelKind } from './hair-paint'
import type { Pixels } from './hair-paint'
import { DAY_TINT, EVENING_TINT, NIGHT_TINT } from './light'
import { backLight, boxOf, createGlint, gateOf, lightAt, litAs, materialsOf, sheenFaultCode, sheenFrame, sheenHead, SHEEN_FRAGMENT_SHADER, SHEEN_PARTS } from './material-light'
import type { MaterialCore, Rgb, SheenState } from './material-light'
import { SHEEN } from './softness'

const MODELS = new URL('../models/natsume/', import.meta.url)
const front = new URL('standing/00_front/natsume_front.model3.json', MODELS)
const frontTextures: string[] = JSON.parse(readFileSync(front, 'utf8')).FileReferences.Textures

/** The ids and the names that the artist gave the meshes, of every model. */
const DRAWABLES = (readdirSync(MODELS, { recursive: true }) as string[])
  .filter(path => path.endsWith('.cdi3.json'))
  .map(path => ({
    path,
    drawables: (JSON.parse(readFileSync(fileURLToPath(new URL(path, MODELS)), 'utf8')) as { Drawables: Array<{ Id: string, Name: string }> }).Drawables,
  }))

/** The description of every model that the manifest of a pose names: one for each of its directions. */
const NAMED = readdirSync(MODELS, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .flatMap(({ name }) => {
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL(`${name}/multi-angle-switch.json`, MODELS)), 'utf8')) as { angles: Array<{ model3: string }> }
    return manifest.angles.map(angle => `${name}/${angle.model3.replace(/model3\.json$/, 'cdi3.json')}`)
  })

/** One texel of a color. */
function paint([r, g, b]: readonly [number, number, number], a = 255): Pixels {
  return { width: 1, height: 1, data: [r, g, b, a] }
}

const GOLD = [236, 190, 90] as const
const WHITE = [240, 238, 246] as const
const HAIR = [80, 56, 52] as const
const NAVY = [72, 80, 110] as const

function unit([r, g, b]: readonly [number, number, number]): Rgb {
  return [r / 255, g / 255, b / 255]
}

/** A core of meshes with these ids, each one triangle. */
function coreOf(ids: readonly string[], clips: readonly number[] = []): MaterialCore {
  return {
    getDrawableCount: () => ids.length,
    getDrawableId: drawable => ids[drawable],
    getDrawableVertices: () => Float32Array.from([0, 0, 1, 0, 0, 1]),
    getDrawableVertexUvs: () => Float32Array.from([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]),
    getDrawableVertexIndices: () => Uint16Array.from([0, 1, 2]),
    getDrawableTextureIndices: () => 0,
    getDrawableMaskCounts: () => ids.map((_, at) => clips[at] ?? 0),
  }
}

const HEAD = { x: 0, y: 0.27, unit: 0.17 }
const BOW_BOX = { x: 0, y: 0, halfW: 0.06, halfH: 0.04 }
const SKIRT_BOX = { x: 0, y: -0.3, halfW: 0.35, halfH: 0.2 }
const ALL_ON = { hair: true, bow: true, skirt: true, back: true }

function frameOf(state: Partial<SheenState> = {}) {
  return sheenFrame({
    head: HEAD,
    strength: 1,
    direction: 0,
    pose: 'standing',
    angles: { x: 0, y: 0, z: 0, yaw: 0, lean: 0 },
    tint: DAY_TINT,
    glint: { amount: 1, sweep: 0 },
    on: ALL_ON,
    still: false,
    bowBox: BOW_BOX,
    skirtBox: SKIRT_BOX,
    ...state,
  })
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

/** The place of the brightest part of the band. */
const BAND = { x: HEAD.x + SHEEN.hair.lightX * HEAD.unit, y: HEAD.y + SHEEN.hair.height * HEAD.unit }

describe('the fault report of the light', () => {
  it('says the log of the compiler after the code, within the length of a report', () => {
    expect(sheenFaultCode(new Error('sheen-shader-uncompiled:fragment:ERROR: 0:7'))).toBe('sheen-failed:sheen-shader-uncompiled:fragment:ERROR: 0:7')
    expect(sheenFaultCode(new Error(`sheen-program-unlinked:${'x'.repeat(900)}`))).toHaveLength(LIMITS.faultChars)
  })

  it('says of any other failure only its kind', () => {
    expect(sheenFaultCode(new TypeError('a text of a page'))).toBe('sheen-failed:TypeError')
    expect(sheenFaultCode('a text')).toBe('sheen-failed:unknown')
  })
})

describe('which meshes get light', () => {
  it('gives the light of hair to the locks of every model, and nothing to her face, eyes, ears, or hands', () => {
    expect(DRAWABLES.map(model => model.path).sort()).toEqual([...NAMED].sort())
    for (const { path, drawables } of DRAWABLES) {
      const ids = drawables.map(drawable => drawable.Id)
      // Each mesh as the gold of a bow, and then as the blue of a skirt.
      const blue = materialsOf(coreOf(ids), [paint(NAVY)])
      const materials = materialsOf(coreOf(ids), [paint(GOLD)]).map((material, at) => material ?? blue[at])
      let hair = 0
      for (const [at, { Name }] of drawables.entries()) {
        const material = materials[at]
        if (material === 'hair') {
          hair += 1
          expect(Name, path).toMatch(/hair|fringe|temple|crown|cascade|tips|wave|loop|undercoat|glow/i)
        }
        if (material === 'skirt')
          expect(Name, path).toMatch(/bottomwear|dress|lining|skirt|petticoat|apron|sash|hem|bow/i)
        if (/face|iris|irides|eye|brow|mouth|\bears?\b|headwear|headband|handwear|footwear|legwear|\bneck\b/i.test(Name) && !/neckwear/i.test(Name))
          expect(material, `${path} ${Name}`).toBeUndefined()
      }
      expect(hair, path).toBeGreaterThan(0)
    }
  })

  it('leaves the sleeves, palms and fingers of the wave unlit', () => {
    const { drawables } = DRAWABLES.find(model => model.path.startsWith('wave/'))!
    const ids = drawables.map(mesh => mesh.Id).filter(id => /^ArtMesh(?:Upper|Forearm|Cuff|[LR](?:Front|Back|Rest))/.test(id))
    expect(ids).toHaveLength(52)
    for (const color of [GOLD, NAVY])
      expect(materialsOf(coreOf(ids), [paint(color)]).every(material => material === undefined)).toBe(true)
  })

  it('finds the bow by its gold, so that the apron and the collar of the same names get none', () => {
    const ids = ['ArtMeshNeckwear', 'ArtMeshNeckwearL2', 'ArtMeshTopwear', 'ArtMeshTopwearL']
    expect(materialsOf(coreOf(ids), [paint(GOLD)])).toEqual(['bow', 'bow', 'bow', 'bow'])
    expect(materialsOf(coreOf(ids), [paint(WHITE)])).toEqual([undefined, undefined, undefined, undefined])
    expect(materialsOf(coreOf(ids), [])).toEqual([undefined, undefined, undefined, undefined])
  })

  it('gives a mesh its light only in a frame that has some for it', () => {
    const materials = materialsOf(coreOf(['ArtMeshBackHair', 'ArtMeshHandwearL', 'ArtMeshTopwearL']), [paint(GOLD)])
    expect([0, 1, 2].map(drawable => litAs(materials, frameOf(), drawable))).toEqual(['hair', undefined, 'bow'])
    expect(litAs(materials, undefined, 0)).toBeUndefined()
    // The bow has a glint only while she turns.
    expect(litAs(materials, frameOf({ glint: { amount: 0, sweep: 0 } }), 2)).toBeUndefined()
    expect(litAs(materials, frameOf({ on: { ...ALL_ON, hair: false, back: false } }), 0)).toBeUndefined()
  })

  it('takes for the skirt the blue meshes only, not the white petticoat of the same names', () => {
    const ids = ['ArtMeshBottomwear', 'ArtMeshBottomwearL6']
    expect(materialsOf(coreOf(ids), [paint(NAVY)])).toEqual(['skirt', 'skirt'])
    expect(materialsOf(coreOf(ids), [paint(WHITE)])).toEqual([undefined, undefined])
  })

  it('gives none to a mesh that another one clips', () => {
    expect(materialsOf(coreOf(['ArtMeshFrontHair', 'ArtMeshFrontHair2'], [0, 1]), [])).toEqual(['hair', undefined])
  })

  it('measures the head under the headband where no face shows', () => {
    const face = { x: 0, y: 0.27, halfW: 0.17, halfH: 0.168 }
    const band = { x: 0, y: 0.5, halfW: 0.2, halfH: 0.1 }
    expect(sheenHead(face, band)).toEqual({ x: 0, y: 0.27, unit: 0.17 })
    expect(sheenHead(undefined, band)!.y).toBeCloseTo(0.6 - 1.9 * 0.17)
    expect(sheenHead(undefined, undefined)).toBeUndefined()
    expect(boxOf(coreOf(['a']), [0])).toEqual({ x: 0.5, y: 0.5, halfW: 0.5, halfH: 0.5 })
    expect(boxOf(coreOf(['a']), [])).toBeUndefined()
  })
})

describe('which colors get light', () => {
  it('keeps the light of hair off the clothes that are painted into the hair meshes', () => {
    expect(gateOf('hair', unit(HAIR))).toBe(1)
    for (const cloth of [WHITE, NAVY, GOLD])
      expect(gateOf('hair', unit(cloth))).toBe(0)
  })

  it('takes no texel of her own textures that the hair rule calls cloth', { timeout: 60_000 }, () => {
    for (const path of frontTextures) {
      const image = readTexture(new URL(path, front))
      let cloth = 0
      let lit = 0
      for (let at = 0; at < image.data.length; at += 4) {
        const [r, g, b, a] = [image.data[at]!, image.data[at + 1]!, image.data[at + 2]!, image.data[at + 3]!]
        if (texelKind(r, g, b, a) !== 'cloth')
          continue
        cloth += 1
        if (gateOf('hair', [r / 255, g / 255, b / 255]) > 0)
          lit += 1
      }
      expect(cloth).toBeGreaterThan(1000)
      expect(lit).toBe(0)
    }
  })

  it('gives the satin to gold only, and the rim to blue only', () => {
    expect(gateOf('bow', unit(GOLD))).toBeGreaterThan(0.9)
    for (const other of [WHITE, NAVY, HAIR])
      expect(gateOf('bow', unit(other))).toBe(0)
    expect(gateOf('skirt', unit(NAVY))).toBe(1)
    // The last one is the bluish shadow of a fold of the white apron.
    for (const other of [WHITE, GOLD, HAIR, [190, 185, 215] as const])
      expect(gateOf('skirt', unit(other))).toBe(0)
  })
})

describe('where the light falls', () => {
  it.each([DAY_TINT, EVENING_TINT, NIGHT_TINT])('balances only hair and fades every light with the scene', (tint) => {
    const front = frameOf({ tint })
    const rear = frameOf({ tint, direction: 180 })
    const half = frameOf({ tint, direction: 180, strength: 0.5 })
    const at = (frame: typeof front) => lightAt(frame, 'hair', unit(HAIR), BAND.x, BAND.y)
    expect(at(rear)[0]).toBeGreaterThan(at(front)[0])
    expect(at(half)).toEqual(at(rear).map(value => value / 2))
    expect(half.glint.amount).toBe(rear.glint.amount / 2)
    expect(lightAt(rear, 'hair', unit(NAVY), BAND.x, BAND.y)).toEqual([0, 0, 0])
    expect(lightAt(rear, 'skirt', unit(NAVY), 0.33, SKIRT_BOX.y)).toEqual(lightAt(front, 'skirt', unit(NAVY), 0.33, SKIRT_BOX.y))
    expect(frameOf({ pose: 'fall_flail' }).fill[0]).toBeLessThan(0)
  })

  it('slides over the hair as the head turns, against the turn', () => {
    const still = frameOf()
    const turned = frameOf({ angles: { x: 30, y: 0, z: 0, yaw: 0, lean: 0 } })
    const left = BAND.x - SHEEN.hair.slideX * HEAD.unit
    const at = (frame: typeof still, x: number): number => sum(lightAt(frame, 'hair', unit(HAIR), x, BAND.y))
    expect(turned.slide[0]).toBeLessThan(0)
    expect(at(turned, left)).toBeGreaterThan(at(still, left) * 1.2)
  })

  it('has soft edges and breaks from strand to strand', () => {
    const frame = frameOf({ on: { ...ALL_ON, back: false } })
    const down = Array.from({ length: 41 }, (_, i) => sum(lightAt(frame, 'hair', unit(HAIR), BAND.x, BAND.y - i * 0.005)))
    for (let i = 1; i < down.length; i += 1)
      expect(Math.abs(down[i]! - down[i - 1]!)).toBeLessThan(down[0]! * 0.25 + 0.01)
    const across = Array.from({ length: 41 }, (_, i) => sum(lightAt(frame, 'hair', unit(HAIR), BAND.x + (i - 20) * 0.01, BAND.y)))
    expect(Math.min(...across)).toBeLessThan(Math.max(...across) * 0.6)
  })

  it('puts the light from behind in the tips, with the color of the hour', () => {
    const [day, evening, night] = [DAY_TINT, EVENING_TINT, NIGHT_TINT].map(backLight)
    expect(sum(evening!)).toBeGreaterThan(sum(day!))
    expect(sum(day!)).toBeGreaterThan(sum(night!))
    expect(evening![0]).toBeGreaterThan(evening![2])
    expect(night![2]).toBeGreaterThan(night![0])
    const tip = (on: boolean): number => sum(lightAt(frameOf({ tint: EVENING_TINT, on: { ...ALL_ON, back: on } }), 'hair', unit(HAIR), 0.3, -0.25))
    expect(tip(true)).toBeGreaterThan(0.05)
    expect(tip(false)).toBeLessThan(0.001)
  })

  it('puts the rim at the sides of the skirt only', () => {
    const at = (x: number): number => sum(lightAt(frameOf(), 'skirt', unit(NAVY), x, SKIRT_BOX.y))
    expect(at(0)).toBe(0)
    expect(at(SKIRT_BOX.halfW * 0.95)).toBeGreaterThan(0.05)
    expect(at(-SKIRT_BOX.halfW * 0.95)).toBeCloseTo(at(SKIRT_BOX.halfW * 0.95))
  })

  it('turns each light off by itself', () => {
    const lit = (part: (typeof SHEEN_PARTS)[number], on: boolean): number => {
      const frame = frameOf({ tint: EVENING_TINT, on: { hair: false, bow: false, skirt: false, back: false, [part]: on } })
      return sum(lightAt(frame, 'hair', unit(HAIR), BAND.x, BAND.y)) + sum(lightAt(frame, 'hair', unit(HAIR), 0.3, -0.25))
        + sum(lightAt(frame, 'bow', unit(GOLD), 0, 0)) + sum(lightAt(frame, 'skirt', unit(NAVY), 0.33, SKIRT_BOX.y))
    }
    for (const part of SHEEN_PARTS) {
      expect(lit(part, true), part).toBeGreaterThan(0.02)
      expect(lit(part, false), part).toBeLessThan(0.001)
    }
  })

  it('stands still and shows no glint with reduced motion', () => {
    const frame = frameOf({ still: true, angles: { x: 30, y: 30, z: 30, yaw: 20, lean: 10 } })
    expect(frame.slide.map(Math.abs)).toEqual([0, 0])
    expect(frame.tilt).toEqual([1, 0])
    expect(frame.glint.amount).toBe(0)
  })
})

describe('the glint of the bow', () => {
  const run = (glint: ReturnType<typeof createGlint>, frames: number, turn: (at: number) => number) => {
    let now = { amount: 0, sweep: 0 }
    for (let at = 0; at < frames; at += 1)
      now = glint.step(turn(at), turn(at), 16)
    return now
  }

  it('shows while she turns, and dies away softly once she stands', () => {
    const glint = createGlint()
    expect(run(glint, 60, () => 0).amount).toBe(0)
    expect(run(glint, 30, at => at * 2).amount).toBeGreaterThan(0.8)
    const soon = run(glint, 10, () => 58).amount
    expect(soon).toBeGreaterThan(0.4)
    expect(run(glint, 200, () => 58).amount).toBe(0)
  })

  it('does not show for the slow motion of standing, or for half a turn that wraps round', () => {
    expect(run(createGlint(), 120, at => Math.sin(at / 60)).amount).toBe(0)
    const glint = createGlint()
    run(glint, 5, () => 179.9)
    expect(run(glint, 1, () => -179.9).amount).toBeLessThan(0.1)
  })
})

describe('the lines of the art stay sharp', () => {
  /**
   * The mean step of brightness from a texel of hair to the one beside it, where the light is brightest, over her
   * own textures: of all pairs, and of the pairs where one side is a dark line.
   */
  it('lowers no step between a dark line and the hair beside it, on the average', { timeout: 60_000 }, () => {
    const frame = frameOf({ tint: EVENING_TINT })
    const luma = (color: Rgb): number => 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]
    const lit = (color: Rgb): number => {
      const add = lightAt(frame, 'hair', color, BAND.x, BAND.y)
      return luma([0, 1, 2].map(i => Math.min(1, color[i]! + add[i]!)) as unknown as Rgb)
    }
    for (const path of frontTextures) {
      const image = readTexture(new URL(path, front))
      const all = { before: 0, after: 0 }
      const lines = { before: 0, after: 0, count: 0 }
      for (let at = 0; at + 7 < image.data.length; at += 8) {
        if (image.data[at + 3]! < 250 || image.data[at + 7]! < 250)
          continue
        const a = unit([image.data[at]!, image.data[at + 1]!, image.data[at + 2]!])
        const b = unit([image.data[at + 4]!, image.data[at + 5]!, image.data[at + 6]!])
        if (gateOf('hair', a) < 0.5 && gateOf('hair', b) < 0.5)
          continue
        const before = Math.abs(luma(a) - luma(b))
        const after = Math.abs(lit(a) - lit(b))
        all.before += before
        all.after += after
        if (Math.min(luma(a), luma(b)) < 0.25 && before > 0.08) {
          lines.before += before
          lines.after += after
          lines.count += 1
        }
      }
      expect(lines.count, path).toBeGreaterThan(100)
      expect(lines.after, path).toBeGreaterThanOrEqual(lines.before)
      expect(all.after, path).toBeGreaterThanOrEqual(all.before)
    }
  })

  it('reads one texel for each pixel, so that nothing is blurred', () => {
    expect(SHEEN_FRAGMENT_SHADER.match(/texture2D/g)).toHaveLength(1)
  })
})
