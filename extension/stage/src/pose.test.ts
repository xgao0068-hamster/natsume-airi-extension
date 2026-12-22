import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { parseMultiAngleManifest } from './multi-angle'
import { anchorsUrl, DEFAULT_POSE_ID, POSE_IDS, PRELOAD_POSE_IDS, poseOfMotion, POSES, poseManifestUrl } from './pose'
import { parsePoseAnchors } from './pose-anchors'

const stageDir = join(dirname(fileURLToPath(import.meta.url)), '..')

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'))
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

  it('uses the switch rules of the design: 4 degrees of hysteresis and a 90 ms crossfade', () => {
    expect(manifest.hysteresisDeg).toBe(4)
    expect(manifest.crossfadeMs).toBe(90)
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

  it('has an idle motion in every direction, which carries the breath and the blink', () => {
    for (const angle of manifest.angles) {
      const model = readJson(join(manifestDir, angle.model3))
      expect(model.FileReferences.Motions.Idle?.length, angle.key).toBeGreaterThan(0)
    }
  })

  it.runIf(id === 'standing')('records the size of the canvas that all directions share', () => {
    expect(manifestJson.canvas.width).toBeGreaterThan(0)
    expect(manifestJson.canvas.height).toBeGreaterThan(0)
  })

  it('has the expression files in every direction, one for each face of the standing pose', () => {
    for (const angle of manifest.angles) {
      const model = readJson(join(manifestDir, angle.model3))
      const keys = model.FileReferences.Expressions.map((expression: any) => /\.([a-z]+)\.exp3\.json$/.exec(expression.File)?.[1])
      for (const key of ['angry', 'sad', 'shy', 'sleepy', 'smile', 'surprised'])
        expect(keys, `${id} ${angle.key}`).toContain(key)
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
