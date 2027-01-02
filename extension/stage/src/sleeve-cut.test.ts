import { expect, it } from 'vitest'

import { QUICK_LEAD_MS, TURN_LEAD_MS } from './crossfade'
import { createBendMemory, createMeshBender, createMeshCapture } from './mesh-deform'
import { POSE_IDS } from './pose'
import { measureCut, sleeveCut } from './sleeves'

const canvas = { a: 2048, b: 0, c: 0, d: -2048, tx: 1024, ty: 1400 }
const view = (pose: string, yawDeg = 0) => ({ pose, angle: { yawDeg } })
const sit = view('sit')
const carry = view('carry')
const toss = view('toss_up')

// Blue edges at the midsection in canvas pixels, as in sleeves.test.ts.
// In the turned views only the near arm has both edges. The two edges
// of a flying puff belong to different tiles. Carry already has its flare.
type Section = [string, number, number, number, number]
const standing: [number, Section][] = [
  [0, ['HandwearR8', 732, 1442, 890, 1438]],
  [0, ['HandwearL8', 1204, 1438, 1362, 1442]],
  [-45, ['HandwearL2', 1109, 1427, 1267, 1452]],
  [-90, ['HandwearL2', 950, 1418, 1112, 1450]],
  [90, ['HandwearR2', 936, 1449, 1094, 1417]],
  [45, ['HandwearR2', 825, 1442, 995, 1415]],
]
const seatLeft: Section = ['HandwearR2', 712, 1470, 836, 1486]
const seatRight: Section = ['HandwearL2', 1257, 1486, 1385, 1469]

function rig(model: ReturnType<typeof view>, [id, x, y, u, v]: Section) {
  const ids = id.split('/').map(name => 'ArtMesh' + name)
  const points = ids.map(() => Float32Array.from([x, y, u, v, x, 1440, u, 1440],
    (p, i) => (i % 2 ? 1400 - p : p - 1024) / 2048))
  const core = {
    getDrawableCount: () => ids.length,
    getDrawableId: (i: number) => ids[i],
    getDrawableVertices: (i: number) => points[i],
  }
  const finish = measureCut(core, model.pose, model.angle.yawDeg === 0)
  const bend = createMeshBender()
  const memory = createBendMemory()
  const capture = createMeshCapture()
  return (cut: ReturnType<typeof sleeveCut>, again: boolean) => {
    let width = 0
    bend(core, canvas, undefined, () => {
      const a = points[0]
      const b = points[points.length - 1]
      width = 2048 * Math.hypot(a[0] - b[2], a[1] - b[3])
    }, undefined, capture, memory, again, cut && finish?.(cut))
    expect(points[0][0]).toBe((x - 1024) / 2048)
    return width
  }
}

function check(from: ReturnType<typeof view>, to: ReturnType<typeof view>, before: Section, after: Section) {
  const lead = from === carry ? QUICK_LEAD_MS : TURN_LEAD_MS
  for (const hz of [30, 60, 120]) {
    const outgoing = rig(from, before)
    const incoming = rig(to, after)
    let previous = outgoing(undefined, false)
    const first = Math.ceil(lead * hz / 1000)
    for (let frame = 1; frame <= first + Math.ceil(0.18 * hz); frame++) {
      const width = frame < first
        ? outgoing(sleeveCut(from, to, frame * 1000 / hz, lead), frame % 2 === 1)
        : incoming(sleeveCut(from, to, (frame - first) * 1000 / hz), (frame - first) % 2 === 1)
      expect(Math.max(width / previous, previous / width), `${from.pose} to ${to.pose} at ${hz} Hz, frame ${frame}`).toBeLessThanOrEqual(1.1)
      previous = width
    }
    expect(previous).toBe(incoming(undefined, false))
  }
}

it('keeps the upper sleeve within ten percent through both seat cuts', () => {
  for (const [yaw, section] of standing) {
    const stand = view('standing', yaw)
    const seated = section[0].includes('HandwearR') ? seatLeft : seatRight
    check(stand, sit, section, seated)
    check(sit, stand, seated, section)
  }
})

it('keeps both upper sleeves within ten percent from the grip through takeoff', () => {
  check(carry, toss, ['HandwearR2', 701, 1352, 846, 1352], ['_left_0_1/_left_0_2', 705, 1332, 875, 1408])
  check(carry, toss, ['HandwearL2', 1239, 1352, 1383, 1352], ['_right_0_0/_right_0_1', 1215, 1408, 1388, 1330])
})

it('leaves every other pose change, turn and gesture alone, even within a lead or release', () => {
  for (const a of POSE_IDS) {
    for (const b of POSE_IDS) {
      if ((a === 'carry' && b === 'toss_up') || (a === 'standing' && b === 'sit') || (a === 'sit' && b === 'standing'))
        continue
      expect(sleeveCut(view(a), view(b), 16, TURN_LEAD_MS)).toBeUndefined()
      expect(sleeveCut(view(a), view(b), 16)).toBeUndefined()
    }
  }
  expect(sleeveCut(view('standing', 180), sit, 20)).toBeUndefined()
  expect(sleeveCut(sit, view('standing', 180), 20, TURN_LEAD_MS)).toBeUndefined()
  expect(sleeveCut(toss, carry, 20)).toBeUndefined()
})

it('keeps seams together and leaves the cuff, elbow, head and skirt untouched on a reused bend', () => {
  const ids = ['ArtMesh_left_0_1', 'ArtMesh_left_0_2', 'ArtMeshHeadwear', 'ArtMeshBottomwear', 'ArtMeshCuffR']
  const rest = Float32Array.from([718, 1334, 450, 1570, 640, 1500], (p, i) => (i % 2 ? 1400 - p : p - 1024) / 2048)
  const vertices = ids.map(() => rest.slice())
  const core = {
    getDrawableCount: () => ids.length,
    getDrawableId: (i: number) => ids[i],
    getDrawableVertices: (i: number) => vertices[i],
  }
  const finish = measureCut(core, 'toss_up', true)!
  const bend = createMeshBender()
  const memory = createBendMemory()
  const capture = createMeshCapture()
  const shift = ({ x, y }: { x: number, y: number }) => ({ x: x + 2, y })
  const drawn = rest.map((p, i) => p + (i % 2 ? 0 : 2 / 2048))
  for (const ms of [0, 50, 160]) {
    const cut = sleeveCut(carry, toss, ms)
    bend(core, canvas, shift, () => {
      expect(vertices[0]).toEqual(vertices[1])
      expect(vertices[0].slice(1)).toEqual(drawn.slice(1))
      for (const other of vertices.slice(2))
        expect(other).toEqual(drawn)
    }, undefined, capture, memory, ms !== 0, cut && finish(cut))
    expect(capture.forMotion(0)).toEqual(drawn)
    if (ms < 150)
      expect(capture.get(0)![0]).toBeGreaterThan(drawn[0])
    else
      expect(capture.get(0)).toEqual(drawn)
    expect(vertices[0]).toEqual(rest)
  }
})
