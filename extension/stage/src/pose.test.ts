import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { parseMultiAngleManifest } from './multi-angle'
import type { PoseId } from './pose'

import { folderOf, GESTURE_NAMES, GESTURES, HAND_PARAMETERS, isGesture } from '../../shared/performances'
import { gestureValues } from './gesture'
import { anchorsUrl, DEFAULT_POSE_ID, isAirPose, POSE_IDS, PRELOAD_POSE_IDS, poseOfMotion, POSES, poseManifestUrl } from './pose'
import { parsePoseAnchors } from './pose-anchors'

const stageDir = join(dirname(fileURLToPath(import.meta.url)), '..')

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** The faces that the art has, for each direction of each pose: all six everywhere. */
const ALL_FACES = ['angry', 'sad', 'shy', 'sleepy', 'smile', 'surprised']
const FACES: Record<PoseId, Record<string, string[]>> = {
  standing: {
    front: ALL_FACES,
    l34: ALL_FACES,
    lside: ALL_FACES,
    back: ALL_FACES,
    rside: ALL_FACES,
    r34: ALL_FACES,
  },
  carry: { front: ALL_FACES },
  sit: { front: ALL_FACES },
  toss_up: { front: ALL_FACES },
  fall_flail: { front: ALL_FACES },
  land_cushion: { front: ALL_FACES },
  wave: { front: ALL_FACES },
  chin: { front: ALL_FACES },
  hips: { front: ALL_FACES },
  giggle: { front: ALL_FACES },
  shush: { front: ALL_FACES },
  readPaper: { front: ALL_FACES },
  holdTea: { front: ALL_FACES },
  bigStretch: { front: ALL_FACES },
  curtsy: { front: ALL_FACES },
  cheeks: { front: ALL_FACES },
  rubEye: { front: ALL_FACES },
  crouchWatch: { front: ALL_FACES },
  cheer: { front: ALL_FACES },
}

describe('poses', () => {
  it('has a definition for every pose id, and the default pose is one of them', () => {
    expect(Object.keys(POSES).sort()).toEqual([...POSE_IDS].sort())
    expect(POSE_IDS).toContain(DEFAULT_POSE_ID)
    for (const id of POSE_IDS)
      expect(POSES[id].id).toBe(id)
  })

  it('resolves the manifest against the stage page', () => {
    expect(poseManifestUrl(POSES.standing, 'file:///opt/natsume/stage/index.html'))
      .toBe('file:///opt/natsume/stage/models/natsume/standing/multi-angle-switch.json')
    expect(poseManifestUrl(POSES.standing, 'file:///a%20b/natsume/stage/index.html'))
      .toBe('file:///a%20b/natsume/stage/models/natsume/standing/multi-angle-switch.json')
    expect(poseManifestUrl(POSES.sit, 'file:///opt/natsume/stage/index.html'))
      .toBe('file:///opt/natsume/stage/models/natsume/sit/multi-angle-switch.json')
    expect(anchorsUrl('file:///opt/natsume/stage/index.html'))
      .toBe('file:///opt/natsume/stage/models/natsume/pose-anchors.json')
  })

  it('shows the carried pose while she is held, the sit pose while she sits, and the standing pose for the rest', () => {
    expect(poseOfMotion('held')).toBe('carry')
    expect(poseOfMotion('sitting')).toBe('sit')
    for (const state of ['standing', 'air', 'landing'] as const)
      expect(poseOfMotion(state)).toBe('standing')
  })

  it('preloads the two poses that are not standing, and nothing else', () => {
    expect([...PRELOAD_POSE_IDS].sort()).toEqual(['carry', 'sit'])
    expect(PRELOAD_POSE_IDS).not.toContain(DEFAULT_POSE_ID)
  })

  it('has anchors that parse, and they agree with the canvas of every pose', () => {
    const anchors = parsePoseAnchors(readJson(join(stageDir, 'models/natsume/pose-anchors.json')))
    const standing = readJson(join(stageDir, POSES.standing.manifestPath))
    expect(anchors.canvas).toEqual(standing.canvas)
    expect(anchors.standingFootY).toBeLessThan(anchors.canvas.height)
    expect(anchors.sit.seatSurfaceY).toBeLessThan(anchors.sit.shoeBottomY)
  })
})

describe.each(POSE_IDS)('the suite of the %s pose', (id) => {
  const manifestPath = join(stageDir, POSES[id].manifestPath)
  const manifestDir = dirname(manifestPath)
  const manifestJson = readJson(manifestPath)
  const manifest = parseMultiAngleManifest(manifestJson)

  const directions = id === 'standing' ? ['front', 'l34', 'lside', 'back', 'rside', 'r34'] : ['front']

  it('is a manifest with its directions in the order of their switch ids: six for the standing pose, the front only for the others', () => {
    expect(manifest.angles.map(angle => angle.switchId)).toEqual(directions.map((_, index) => index))
    expect(manifest.angles.map(angle => angle.key)).toEqual(directions)
  })

  it('uses the switch rules of the design: 4 degrees of hysteresis, and a 90 ms crossfade or 150 ms for a gesture', () => {
    expect(manifest.hysteresisDeg).toBe(4)
    // The squat is far lower than the standing body: the two must not show long (PRO-1351).
    expect(manifest.crossfadeMs).toBe(id === 'crouchWatch' ? 50 : isGesture(id) ? 150 : 90)
  })

  it('has every file that each direction refers to', () => {
    for (const angle of manifest.angles) {
      const modelPath = join(manifestDir, angle.model3)
      expect(existsSync(modelPath), angle.model3).toBe(true)

      const model = readJson(modelPath)
      const references = model.FileReferences
      const files: string[] = [references.Moc, ...references.Textures]
      for (const key of ['Physics', 'DisplayInfo'])
        if (references[key])
          files.push(references[key])
      for (const expression of references.Expressions ?? [])
        files.push(expression.File)
      for (const group of Object.values<any[]>(references.Motions ?? {}))
        for (const motion of group)
          files.push(motion.File)

      for (const file of files)
        expect(existsSync(join(dirname(modelPath), file)), `${angle.key}: ${file}`).toBe(true)
    }
  })

  // The poses of the air have no motion of their own: the stage writes their parameters for each phase.
  it.runIf(!isAirPose(id))('has an idle motion in every direction, which carries the breath and the blink', () => {
    for (const angle of manifest.angles) {
      const model = readJson(join(manifestDir, angle.model3))
      expect(model.FileReferences.Motions.Idle?.length, angle.key).toBeGreaterThan(0)
    }
  })

  it.runIf(id === 'standing')('records the size of the canvas that all directions share', () => {
    expect(manifestJson.canvas.width).toBeGreaterThan(0)
    expect(manifestJson.canvas.height).toBeGreaterThan(0)
  })

  it('has exactly the expression files that the table lists, in every direction', () => {
    expect(Object.keys(FACES[id])).toEqual(directions)
    for (const angle of manifest.angles) {
      const model = readJson(join(manifestDir, angle.model3))
      const keys = model.FileReferences.Expressions.map((expression: any) => /\.([a-z]+)\.exp3\.json$/.exec(expression.File)?.[1])
      expect(keys.sort(), `${id} ${angle.key}`).toEqual(FACES[id][angle.key])
    }
  })

  it('writes only parameters that the model of the direction has, in every expression', () => {
    for (const angle of manifest.angles) {
      const modelPath = join(manifestDir, angle.model3)
      const model = readJson(modelPath)
      const display = readJson(join(dirname(modelPath), model.FileReferences.DisplayInfo))
      const ids = new Set(display.Parameters.map((parameter: any) => parameter.Id))
      for (const expression of model.FileReferences.Expressions) {
        for (const parameter of readJson(join(dirname(modelPath), expression.File)).Parameters)
          expect(ids.has(parameter.Id), `${id} ${angle.key} ${expression.File}: ${parameter.Id}`).toBe(true)
      }
    }
  })

  it('names the expressions by an English key in the file name', () => {
    const front = readJson(join(manifestDir, manifest.angles[0]!.model3))
    const keys = front.FileReferences.Expressions.map((expression: any) => /\.([a-z]+)\.exp3\.json$/.exec(expression.File)?.[1])

    expect(keys.sort()).toEqual(['angry', 'sad', 'shy', 'sleepy', 'smile', 'surprised'])
  })

  it.runIf(id !== 'standing')('has the parameters that the stage writes to the pose, in the model of the pose', () => {
    for (const angle of manifest.angles) {
      const model = readJson(join(manifestDir, angle.model3))
      const display = readJson(join(dirname(join(manifestDir, angle.model3)), model.FileReferences.DisplayInfo))
      const ids = new Set(display.Parameters.map((parameter: any) => parameter.Id))
      for (const key of ['ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamBodyLean', 'ParamArmLSwing', 'ParamArmRSwing', 'ParamBustY'])
        expect(ids.has(key), `${id} ${angle.key}: ${key}`).toBe(true)
    }
  })
})

describe('the models of the gestures (PRO-1237)', () => {
  const front = (name: string): string => join(stageDir, 'models/natsume', name, '00_front')

  it('has the parameters that a gesture moves and limits, in the model of its pose', () => {
    for (const name of GESTURE_NAMES) {
      // The files of the art have names of their own, so the manifest of the suite leads to them.
      const suite = join(stageDir, 'models/natsume', folderOf(name))
      const model = join(suite, readJson(join(suite, 'multi-angle-switch.json')).angles[0].model3)
      const display = readJson(join(dirname(model), readJson(model).FileReferences.DisplayInfo))
      const ids = new Set(display.Parameters.map((parameter: any) => parameter.Id))
      const gesture = GESTURES[name]
      const used = [
        ...Object.keys('limits' in gesture ? gesture.limits : {}),
        ...('curves' in gesture ? gesture.curves.map(curve => curve.parameter) : []),
        ...('knees' in gesture ? [gesture.knees.parameter] : []),
      ]
      for (const parameter of used)
        expect(ids.has(parameter), `${name}: ${parameter}`).toBe(true)
    }
  })

  it('has all eight joint parameters on each hand of the wave', () => {
    const display = readJson(join(front('wave'), 'natsume_wave.cdi3.json'))
    const hands = display.Parameters.map(({ Id }: { Id: string }) => Id).filter((id: string) => id.startsWith('ParamHand'))
    expect(hands.sort()).toEqual([...HAND_PARAMETERS.L, ...HAND_PARAMETERS.R].sort())
  })

  it('plays all ten wave tracks once, at every sample and linearly between samples (PRO-1451)', () => {
    const motion = readJson(join(front('wave'), 'wave.motion3.json'))
    expect(motion.Curves).toHaveLength(10)
    expect(GESTURES.wave.ms).toBe(motion.Meta.Duration * 1000)
    const at = (ms: number) => Object.fromEntries(gestureValues('wave', ms).map(({ parameter, value }) => [parameter, value]))
    expect(gestureValues('wave', 0)).toHaveLength(10)
    for (const { Id, Segments } of motion.Curves) {
      expect(at(0)[Id]).toBe(0)
      expect(at(3400)[Id]).toBe(0)
      for (let i = 2; i < Segments.length; i += 3) {
        const end = Segments[i + 1] * 1000
        expect(Segments[i]).toBe(0)
        expect(at(end)[Id]).toBeCloseTo(Segments[i + 2], 9)
        const quarter = (Segments[i - 2] * 3000 + end) / 4
        expect(at(quarter)[Id]).toBeCloseTo((3 * Segments[i - 1] + Segments[i + 2]) / 4, 9)
      }
    }
  })
})
