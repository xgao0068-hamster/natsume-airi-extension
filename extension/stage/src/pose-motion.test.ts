import type { ParameterAccess, PoseValues } from './pose-motion'

import { describe, expect, it } from 'vitest'

import {
  createPoseMotion,
  FULL_TILT_SPEED,
  LANDING_MS,
  neutralPose,
  POSE_PARAMETERS,
  targetPose,
  writePose,
} from './pose-motion'

describe('the target pose of a state', () => {
  it('standing asks for nothing', () => {
    expect(targetPose({ state: 'standing', vx: 900, vy: 900, sinceMs: 0 })).toEqual(neutralPose())
  })

  it('held raises the arms and leans her back', () => {
    const pose = targetPose({ state: 'held', vx: 0, vy: 0, sinceMs: 0 })
    expect(pose.armL).toBeGreaterThan(0.5)
    expect(pose.armR).toBeGreaterThan(0.5)
    expect(pose.bodyLean).toBeLessThan(0)
  })

  it('in the air the body tilts into the flight, to the right and to the left', () => {
    const right = targetPose({ state: 'air', vx: 1000, vy: 0, sinceMs: 0 })
    const left = targetPose({ state: 'air', vx: -1000, vy: 0, sinceMs: 0 })
    expect(right.bodyAngleZ).toBeGreaterThan(0)
    expect(left.bodyAngleZ).toBeLessThan(0)
    expect(right.bodyAngleZ).toBeCloseTo(-left.bodyAngleZ)
  })

  it('in the air the tilt stops growing at the full tilt speed', () => {
    const full = targetPose({ state: 'air', vx: FULL_TILT_SPEED, vy: 0, sinceMs: 0 })
    const more = targetPose({ state: 'air', vx: FULL_TILT_SPEED * 5, vy: 0, sinceMs: 0 })
    expect(more.bodyAngleZ).toBeCloseTo(full.bodyAngleZ)
    expect(Math.abs(more.bodyAngleZ)).toBeLessThanOrEqual(1)
  })

  it('in the air the arms rise more when she falls than when she rises', () => {
    const falling = targetPose({ state: 'air', vx: 0, vy: 2000, sinceMs: 0 })
    const rising = targetPose({ state: 'air', vx: 0, vy: -2000, sinceMs: 0 })
    expect(falling.armL).toBeGreaterThan(rising.armL)
  })

  it('landing sinks and comes back in 150 ms', () => {
    const at = (sinceMs: number) => targetPose({ state: 'landing', vx: 0, vy: 0, sinceMs })
    expect(at(0).bodyAngleY).toBeCloseTo(0)
    expect(at(LANDING_MS / 2).bodyAngleY).toBeLessThan(-0.5)
    expect(at(LANDING_MS).bodyAngleY).toBeCloseTo(0)
    expect(at(LANDING_MS * 3).bodyAngleY).toBeCloseTo(0)
  })

  it('a speed that is not a number does not break the pose', () => {
    const pose = targetPose({ state: 'air', vx: Number.NaN, vy: Number.POSITIVE_INFINITY, sinceMs: 0 })
    for (const value of Object.values(pose))
      expect(Number.isFinite(value)).toBe(true)
  })
})

describe('the motion over time', () => {
  it('moves toward the target a little in each frame, and does not jump', () => {
    const motion = createPoseMotion()
    motion.step(0)
    motion.set('air', 0, 1800, 0)
    const first = motion.step(16).bodyAngleZ
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(0.8)
    let last = first
    for (let time = 32; time <= 400; time += 16) {
      const value = motion.step(time).bodyAngleZ
      expect(value).toBeGreaterThanOrEqual(last)
      last = value
    }
    expect(last).toBeCloseTo(0.8, 1)
  })

  it('goes back to the neutral pose when she stands', () => {
    const motion = createPoseMotion()
    motion.step(0)
    motion.set('held', 0)
    for (let time = 16; time <= 500; time += 16)
      motion.step(time)
    expect(motion.step(516).armL).toBeGreaterThan(0.7)
    motion.set('standing', 516)
    for (let time = 532; time <= 1500; time += 16)
      motion.step(time)
    expect(Math.abs(motion.step(1516).armL)).toBeLessThan(0.01)
  })

  it('the landing ends by itself and stands', () => {
    const motion = createPoseMotion()
    motion.step(0)
    motion.set('landing', 100)
    expect(motion.state).toBe('landing')
    motion.step(100 + LANDING_MS / 2)
    expect(motion.state).toBe('landing')
    motion.step(100 + LANDING_MS + 1)
    expect(motion.state).toBe('standing')
  })

  it('the landing dips below the middle, and comes back', () => {
    const motion = createPoseMotion()
    motion.step(0)
    motion.set('landing', 0)
    let lowest = 0
    for (let time = 8; time <= LANDING_MS; time += 8)
      lowest = Math.min(lowest, motion.step(time).bodyAngleY)
    expect(lowest).toBeLessThan(-0.3)
    for (let time = LANDING_MS + 8; time <= LANDING_MS + 600; time += 8)
      motion.step(time)
    expect(Math.abs(motion.step(LANDING_MS + 608).bodyAngleY)).toBeLessThan(0.01)
  })

  it('reduced motion keeps the pose small', () => {
    const normal = createPoseMotion()
    const reduced = createPoseMotion({ reducedMotion: true })
    for (const motion of [normal, reduced]) {
      motion.step(0)
      motion.set('air', 0, 1800, 0)
      for (let time = 16; time <= 600; time += 16)
        motion.step(time)
    }
    expect(Math.abs(reduced.step(616).bodyAngleZ)).toBeLessThan(Math.abs(normal.step(616).bodyAngleZ) / 2)
  })

  it('a long pause counts as 100 ms at most, so the pose does not jump after the page was hidden', () => {
    const motion = createPoseMotion()
    motion.step(0)
    motion.set('air', 0, 1800, 0)
    expect(motion.step(60_000).bodyAngleZ).toBeLessThan(0.8)
  })
})

function fakeCore(ranges: Record<string, [number, number]>) {
  const added: Array<[string, number]> = []
  const core: ParameterAccess = {
    getParameterIndex: id => Object.keys(ranges).indexOf(id),
    getParameterMinimumValue: index => (Object.values(ranges)[index] as [number, number])[0],
    getParameterMaximumValue: index => (Object.values(ranges)[index] as [number, number])[1],
    addParameterValueById: (id, value) => { added.push([id, value]) },
  }
  return { core, added }
}

describe('writing the pose into a model', () => {
  const ranges = {
    [POSE_PARAMETERS.bodyAngleZ]: [-10, 10] as [number, number],
    [POSE_PARAMETERS.armL]: [0, 1] as [number, number],
  }

  it('adds nothing for a pose at rest, so the idle motion is left alone', () => {
    const { core, added } = fakeCore(ranges)
    writePose(core, neutralPose())
    expect(added).toEqual([])
  })

  it('adds a share of the range: 1 is the distance to the maximum, -1 is the distance to the minimum', () => {
    const { core, added } = fakeCore(ranges)
    const pose: PoseValues = { ...neutralPose(), bodyAngleZ: 0.5 }
    writePose(core, pose)
    expect(added).toEqual([[POSE_PARAMETERS.bodyAngleZ, 5]])
    added.length = 0
    writePose(core, { ...neutralPose(), bodyAngleZ: -1 })
    expect(added).toEqual([[POSE_PARAMETERS.bodyAngleZ, -10]])
  })

  it('measures from the middle of a range that does not start at the minus of its end', () => {
    const { core, added } = fakeCore(ranges)
    writePose(core, { ...neutralPose(), armL: 1 })
    expect(added).toEqual([[POSE_PARAMETERS.armL, 0.5]])
  })

  it('skips a parameter that the model does not have, and a value beyond one is cut', () => {
    const { core, added } = fakeCore({})
    writePose(core, { ...neutralPose(), bodyAngleZ: 1, armL: 1 })
    expect(added).toEqual([])
    const second = fakeCore(ranges)
    writePose(second.core, { ...neutralPose(), bodyAngleZ: 7 })
    expect(second.added).toEqual([[POSE_PARAMETERS.bodyAngleZ, 10]])
  })
})
