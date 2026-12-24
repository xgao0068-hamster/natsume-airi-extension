import { describe, expect, it } from 'vitest'

import { SEAT } from '../../body/window-seat'
import { keepInWindow, pivotOf, transformedBounds, transformPoint, turnAbout } from './figure-motion'
import { createBalance, createPendulum, createSeatSwing, PENDULUM, SEAT_HANG, SEAT_SWING, seatHang } from './pendulum'

const degrees = (radians: number) => radians * 180 / Math.PI

/** A held body and a pointer that moves at `speed(ms)`, with frames that come unevenly. */
function hold(pendulum = createPendulum(), catchSpeed = 0) {
  let now = 1000
  let x = 500
  pendulum.step(now)
  pendulum.hold(catchSpeed)
  pendulum.pointer(x, now)
  let n = 0
  return {
    pendulum,
    run(ms: number, speed: number): { at: number, angle: number }[] {
      const out: { at: number, angle: number }[] = []
      for (const end = now + ms; now < end;) {
        const dt = [13, 19, 16, 22, 11][n++ % 5]!
        now += dt
        if (speed !== 0) {
          x += speed * dt / 1000
          pendulum.pointer(x, now)
        }
        out.push({ at: now, angle: pendulum.step(now) })
      }
      return out
    },
  }
}

/** The times that the angle crosses upright, in milliseconds. */
function crossings(frames: { at: number, angle: number }[]): number[] {
  return frames.slice(1).filter((frame, i) => frame.angle !== 0 && frames[i]!.angle * frame.angle < 0).map(frame => frame.at)
}

describe('how she hangs while she is held (PRO-1246)', () => {
  it('lags behind a pointer that sets off, and swings forward when it stops', () => {
    const t = hold()
    // To the right: her feet are left behind, to the left, which is clockwise.
    const off = t.run(150, 900)
    expect(Math.max(...off.map(frame => frame.angle))).toBeGreaterThan(0.1)
    t.run(1500, 900)
    const stop = t.run(400, 0)
    expect(Math.min(...stop.map(frame => frame.angle))).toBeLessThan(-0.1)
  })

  it('swings two or three times in about a second after the pointer stops, each time less, and then hangs still', () => {
    const t = hold()
    t.run(2000, 1000)
    const after = t.run(3000, 0)
    const start = after[0]!.at
    const early = crossings(after).filter(at => at - start < 1100)
    expect(early.length).toBeGreaterThanOrEqual(3)
    const periods = early.slice(1).map((at, i) => (at - early[i]!) * 2)
    for (const period of periods)
      expect(Math.abs(period - 2 * Math.PI / PENDULUM.omega * 1000)).toBeLessThan(100)
    const most = (from: number, to: number) => Math.max(...after.filter(frame => frame.at - start >= from && frame.at - start < to).map(frame => Math.abs(frame.angle)))
    expect(most(600, 1100)).toBeLessThan(most(0, 500) * 0.6)
    expect(after.filter(frame => frame.at - start > 2400).every(frame => frame.angle === 0)).toBe(true)
  })

  it('swings further at a faster pointer, and never past the most', () => {
    const most = (speed: number) => Math.max(...hold().run(400, speed).map(frame => Math.abs(frame.angle)))
    expect(most(1200)).toBeGreaterThan(most(300) * 2)
    expect(most(8000)).toBeLessThanOrEqual(PENDULUM.maxAngle + 1e-9)
  })

  it('goes on the way that she flew when she is caught', () => {
    const t = hold(createPendulum(), 1500)
    // Caught on the way to the right: her feet go on to the right, which is counterclockwise.
    expect(Math.min(...t.run(250, 0).map(frame => frame.angle))).toBeLessThan(-0.2)
  })

  it('gives the speed of her swing when she is let go, and stands upright soon after', () => {
    const t = hold()
    // Long enough to hang straight again, so that the stop is the only thing that swings her.
    t.run(3000, 1000)
    let frames = t.run(16, 0)
    // To just past upright after the stop, on the fast way.
    for (let i = 0; i < 60 && !(frames.at(-1)!.angle < 0); i += 1)
      frames = t.run(16, 0)
    const sway = t.pendulum.release()
    expect(sway.vx).toBeGreaterThan(100)
    const after = t.run(400, 0)
    expect(after.at(-1)!.angle).toBe(0)
    const steps = after.slice(1).map((frame, i) => degrees(Math.abs(frame.angle - after[i]!.angle)))
    expect(Math.max(...steps)).toBeLessThan(8)
  })

  it('gets a smaller tilt at the edge of the window and is not slid off the pointer', () => {
    const window = { width: 216, height: 312 }
    const body = { x: 68, y: 60, width: 80, height: 250 }
    const pivot = { x: 108, y: 90 }
    const wanted = { x: 0, y: 0, angle: 35 * Math.PI / 180, scaleX: 1, scaleY: 1, bend: 0, bow: 0 }
    const kept = keepInWindow(wanted, pivot, body, window, { pinned: true })
    expect(kept.x).toBeCloseTo(0, 6)
    expect(kept.angle).toBeGreaterThan(0.1)
    expect(kept.angle).toBeLessThan(wanted.angle)
    const box = transformedBounds(kept, pivot, body)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(window.width)
  })
})

describe('her balance on a window that moves (PRO-1246)', () => {
  function run(vx: number, vy: number) {
    const balance = createBalance()
    let now = 1000
    balance.step(now)
    balance.jolt(vx, vy)
    return Array.from({ length: 90 }, () => balance.step(now += 16))
  }

  it('leans against a window that sets off and on forward when it stops', () => {
    expect(Math.min(...run(900, 0).slice(0, 15).map(frame => frame.lean))).toBeLessThan(-4)
    expect(Math.max(...run(-900, 0).slice(0, 15).map(frame => frame.lean))).toBeGreaterThan(4)
  })

  it('gives at the knees when the window sets off upward', () => {
    expect(Math.min(...run(0, -900).slice(0, 15).map(frame => frame.knee))).toBeLessThan(-0.03)
  })

  it('is still again', () => {
    expect(run(900, 900).at(-1)).toEqual({ lean: 0, knee: 0 })
  })
})

describe('the swing under a window (PRO-1246)', () => {
  function run(swing: ReturnType<typeof createSeatSwing>, from: number, ms: number): number[] {
    return Array.from({ length: Math.ceil(ms / 40) }, (_, i) => swing.step(from + i * 40))
  }
  const turns = (angles: number[]) => angles.slice(1).filter((angle, i) => angle * angles[i]! < 0).length

  it('swings two or three times when she sits down, at most five degrees, and stops', () => {
    const swing = createSeatSwing({ random: () => 0 })
    swing.set(true, false, 0)
    const angles = run(swing, 0, 2000)
    expect(Math.max(...angles.map(Math.abs))).toBeGreaterThan(2)
    expect(Math.max(...angles.map(Math.abs))).toBeLessThanOrEqual(5)
    expect(turns(angles)).toBeGreaterThanOrEqual(3)
    expect(turns(angles)).toBeLessThanOrEqual(6)
    expect(angles.at(-1)).toBe(0)
  })

  it('swings when she gets up, and moves a little once in a while as long as she sits', () => {
    const swing = createSeatSwing({ random: () => 0 })
    swing.set(true, false, 0)
    run(swing, 0, 2000)
    const later = run(swing, SEAT_SWING.idleEveryMs, 2000)
    expect(Math.max(...later.map(Math.abs))).toBeGreaterThan(0.4)
    expect(Math.max(...later.map(Math.abs))).toBeLessThanOrEqual(SEAT_SWING.idleDegrees)
    swing.set(false, false, 40_000)
    expect(Math.max(...run(swing, 40_000, 1000).map(Math.abs))).toBeGreaterThan(1)
  })

  it('does not move while she is calm, or with reduced motion', () => {
    for (const [options, calm] of [[{}, true], [{ reducedMotion: true }, false]] as const) {
      const swing = createSeatSwing({ ...options, random: () => 0 })
      swing.set(true, calm, 0)
      expect(run(swing, 0, 40_000).every(angle => angle === 0)).toBe(true)
    }
  })

  it('turns her and the seat by the same angle about the same point, the edge of the window', () => {
    expect(SEAT_HANG).toEqual({ boardDepth: SEAT.boardDepth, headroom: SEAT.headroom })
    const body = { x: 68, y: 60, width: 80, height: 250 }
    const seatY = 190
    const hang = seatHang(body, seatY)
    const k = (seatY - body.y) / SEAT.headroom
    expect(hang).toEqual({ x: 108, y: seatY - SEAT.boardDepth * k })
    const pivot = pivotOf('seat', body, { sit: { seatY, bottom: 260 }, grip: { x: 108, y: 90 } })
    const rest = { x: 0, y: 0, angle: 0, scaleX: 1, scaleY: 1, bend: 0, bow: 0 }
    const turned = turnAbout(rest, pivot, hang, 0.08)
    for (const point of [{ x: 90, y: seatY }, { x: 130, y: 250 }, hang]) {
      const dx = point.x - hang.x
      const dy = point.y - hang.y
      const moved = transformPoint(turned, pivot, point)
      expect(moved.x).toBeCloseTo(hang.x + dx * Math.cos(0.08) - dy * Math.sin(0.08), 6)
      expect(moved.y).toBeCloseTo(hang.y + dx * Math.sin(0.08) + dy * Math.cos(0.08), 6)
    }
  })
})
