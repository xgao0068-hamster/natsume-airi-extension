import type { SleeveTiming } from './sleeves'

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

import { QUICK_LEAD_MS, TURN_LEAD_MS, TURN_RISE_MS } from './crossfade'
import { createBendMemory, createMeshBender, createMeshCapture } from './mesh-deform'
import { POSE_IDS } from './pose'
import { parsePoseAnchors } from './pose-anchors'
import { sleeveCut, sleeveTiming, sleeveTransition, sleeveWidth } from './sleeves'

const root = new URL('../models/natsume/', import.meta.url)
const read = (file: URL) => JSON.parse(readFileSync(file, 'utf8'))
const data = read(new URL('pose-anchors.json', root))
const anchors = parsePoseAnchors(data).sleeves!
const canvas = { a: 2048, b: 0, c: 0, d: -2048, tx: 1024, ty: 1400 }
const views = Object.keys(anchors).map((key) => {
  const slash = key.indexOf('/')
  return { pose: key.slice(0, slash), angle: { model3: key.slice(slash + 1) }, ...anchors[key] }
})
type View = typeof views[number]
type Section = NonNullable<View['left']>

it('matches the measured sections to the current mesh and atlas of every participating model', () => {
  const keys = []
  for (const pose of ['standing', 'sit', 'carry', 'toss_up']) {
    const manifest = read(new URL(pose + '/multi-angle-switch.json', root))
    for (const { model3 } of manifest.angles) {
      const key = pose + '/' + model3
      keys.push(key)
      const file = new URL(key, root)
      const { Moc, Textures } = read(file).FileReferences
      const hash = createHash('sha256')
      for (const path of [Moc, ...Textures])
        hash.update(readFileSync(new URL(path, file)))
      const { sha256, ...sections } = data.sleeves[key]
      hash.update(JSON.stringify(sections))
      expect(sha256, 'Run scripts/sleeve-anchors.mjs for ' + key).toBe(hash.digest('hex'))
    }
  }
  expect(Object.keys(anchors).sort()).toEqual(keys.sort())
  for (const view of views) {
    for (const section of [view.left, view.right]) {
      if (section) {
        expect(section.meshes.length).toBeGreaterThan(0)
        expect(sleeveWidth(section)).toBeGreaterThan(0)
      }
    }
  }
  for (const pose of ['sit', 'carry', 'toss_up', 'standing'])
    expect(views.some(v => v.pose === pose && v.left && v.right)).toBe(true)
})

function points(section: Section) {
  return Float32Array.from(section.edges.flat(), (p, i) => (i % 2 ? 1400 - p : p - 1024) / 2048)
}

// Put a vertex on each edge and measure its drawn position, including
// the case where two tiles share the same cross section.
function rig(timing: SleeveTiming, incoming: boolean, section: Section) {
  const ids = section.meshes
  const rest = points(section)
  return (frame: number) => {
    const finish = sleeveCut({ ...timing, frame }, incoming, ids, canvas)
    const p = rest.slice()
    const q = rest.slice()
    finish?.(0)?.(p, rest, 0)
    finish?.(ids.length - 1)?.(q, rest, 0)
    return 2048 * Math.hypot(p[0] - q[2], p[1] - q[3])
  }
}

it.each([30, 60, 120])('meets at the mean within ten percent per refresh for every pair at %i Hz', (hz) => {
  const step = 1000 / hz
  for (const from of views) {
    for (const to of views) {
      if (from === to)
        continue
      const lead = from.pose === 'carry' && to.pose === 'toss_up' ? QUICK_LEAD_MS : TURN_LEAD_MS
      const timing = sleeveTiming(anchors, from, to, lead, step)
      for (const side of ['left', 'right'] as const) {
        const a = from[side]
        const b = to[side]
        if (!a || !b || sleeveWidth(a) === sleeveWidth(b))
          continue
        const { steps, rise } = timing!
        expect(steps + rise).toBe(Math.ceil(lead / step) + Math.ceil(TURN_RISE_MS / step))
        const outgoing = rig(timing!, false, a)
        const incoming = rig(timing!, true, b)
        const mean = (sleeveWidth(a) + sleeveWidth(b)) / 2
        expect(outgoing(steps)).toBeCloseTo(mean, 3)
        expect(incoming(steps)).toBeCloseTo(mean, 3)
        let last = outgoing(0)
        expect(last).toBeCloseTo(sleeveWidth(a), 3)
        for (let frame = 1; frame <= steps + rise; frame++) {
          const width = frame < steps ? outgoing(frame) : incoming(frame)
          expect(Math.max(width / last, last / width), [from.angle.model3, to.angle.model3, side, frame].join(' ')).toBeLessThanOrEqual(1.1)
          last = width
        }
        expect(last).toBeCloseTo(sleeveWidth(b), 3)
      }
    }
  }
})

it('does not move a sleeve if its counterpart or the entire anchor table is absent', () => {
  const missing: View = { pose: 'missing', angle: { model3: '' } }
  for (const view of views) {
    for (const other of views) {
      const timing = sleeveTiming(anchors, view, other, TURN_LEAD_MS, 1000 / 60)
      if (!timing)
        continue
      for (const side of ['left', 'right'] as const) {
        const section = view[side]
        if (section && !other[side])
          expect(sleeveCut({ ...timing, frame: 1 }, false, section.meshes, canvas)).toBeUndefined()
        if (!section && other[side])
          expect(sleeveCut({ ...timing, frame: timing.steps }, true, other[side].meshes, canvas)).toBeUndefined()
      }
    }
    expect(sleeveTiming(undefined, view, view, TURN_LEAD_MS, 1000 / 60)).toBeUndefined()
    expect(sleeveTiming(anchors, view, missing, TURN_LEAD_MS, 1000 / 60)).toBeUndefined()
    expect(sleeveTiming(anchors, missing, view, TURN_LEAD_MS, 1000 / 60)).toBeUndefined()
  }
})

it('only runs on the two seat cuts and the switch from grip to takeoff', () => {
  const pairs = POSE_IDS.flatMap(a => POSE_IDS.filter(b => sleeveTransition(a, b)).map(b => [a, b]))
  expect(pairs.sort()).toEqual([['carry', 'toss_up'], ['sit', 'standing'], ['standing', 'sit']])
})

it('keeps tiles together on a reused bend without moving the head, skirt, cuff or motion sample', () => {
  const toss = views.find(v => v.pose === 'toss_up')!
  const carry = views.find(v => v.pose === 'carry')!
  const ids = [...toss.left!.meshes, 'ArtMeshHeadwear', 'ArtMeshBottomwear', 'ArtMeshCuffR']
  const rest = points(toss.left!)
  const vertices = ids.map(() => rest.slice())
  const core = {
    getDrawableCount: () => ids.length,
    getDrawableId: (i: number) => ids[i],
    getDrawableVertices: (i: number) => vertices[i],
  }
  const bend = createMeshBender()
  const memory = createBendMemory()
  const capture = createMeshCapture()
  const deform = ({ x, y }: { x: number, y: number }) => ({ x: x + 2, y })
  const drawn = rest.map((p, i) => p + (i % 2 ? 0 : 2 / 2048))
  const timing = sleeveTiming(anchors, carry, toss, QUICK_LEAD_MS, 1000 / 60)!
  for (const elapsed of [0, 1, timing.rise]) {
    const finish = sleeveCut({ ...timing, frame: timing.steps + elapsed }, true, ids, canvas)
    const draw = () => {
      for (const tile of vertices.slice(1, toss.left!.meshes.length))
        expect(tile).toEqual(vertices[0])
      for (const other of vertices.slice(toss.left!.meshes.length))
        expect(other).toEqual(drawn)
    }
    bend({ core, toWindow: canvas, deform, draw, capture, memory, again: elapsed > 0, finish })
    expect(capture.forMotion(0)).toEqual(drawn)
    if (elapsed < timing.rise)
      expect(capture.get(0)![0]).toBeGreaterThan(drawn[0])
    else
      expect(capture.get(0)).toEqual(drawn)
    expect(vertices[0]).toEqual(rest)
  }
})
