/**
 * The account of a few seconds of the stage, for `stage-stats`: how long she was at each pace and why, the
 * frames drawn, the time of the parts of a frame, and the messages from the main layer. The offline
 * measurement sees none of what only the real machine does, so this is read there. It does not touch the
 * page, so a test can run it.
 */

import type { StageStats } from '../../shared/messages'
import type { Pace } from './frame-rate'
import type { StatsReport } from './frame-stats'
import type { MotionPart } from './motion-speed'

import { SEEN_PX_PER_SECOND } from './motion-speed'

/** What of the report is not counted here, but is the same for all of its time. */
export type StageFacts = Omit<StageStats, 'seconds' | 'paces' | 'why' | 'parts' | 'messages' | 'speeds' | 'fastest' | 'jumps'>

/** How fast her body and her face went in one frame, in pixels of the screen a second, and by which mesh. */
export type SpeedSample = Readonly<Record<MotionPart, { perSecond: number, mesh: string | undefined }>>

export interface Ledger {
  /** A frame was drawn at `atMs`, and from now on the pace is this, for these reasons. */
  frame: (atMs: number, pace: Pace, reasons: readonly string[]) => void
  /** The time of the parts of frames, as the meter gives it. */
  parts: (parts: StatsReport['parts']) => void
  /** A message of this type came, and took this long to handle. */
  message: (type: string, ms: number) => void
  speed: (sample: SpeedSample) => void
  /** This parameter or part jumped, and kept an update of the core from being left out. */
  jump: (name: string) => void
  finish: (atMs: number, facts: StageFacts) => StageStats
}

/** The names that go out. More than this are not named, and the message would be refused with them. */
const MOST_NAMES = 32
/** The meshes, and the parameters and parts, that are named. */
const MOST_WORST = 5

const round = (ms: number): number => Math.round(ms * 100) / 100

export function createLedger(start: { atMs: number, pace: Pace, reasons: readonly string[] }): Ledger {
  const paces = new Map<Pace, { ms: number, frames: number, entered: number }>()
  const why = new Map<string, { ms: number, rises: number }>()
  const parts = new Map<string, { calls: number, ms: number }>()
  const messages = new Map<string, { count: number, ms: number }>()
  const speeds: Record<MotionPart, number[]> = { body: [], face: [] }
  const fastest = new Map<string, { frames: number, max: number }>()
  const jumps = new Map<string, number>()
  let { atMs: last, pace, reasons } = start

  const paceAt = (name: Pace) => paces.get(name) ?? paces.set(name, { ms: 0, frames: 0, entered: 0 }).get(name)!
  const whyAt = (name: string) => why.get(name) ?? why.set(name, { ms: 0, rises: 0 }).get(name)!

  /** Gives the time since the last frame to the pace and the reasons that were in force for it. */
  function spend(atMs: number): void {
    const ms = Math.max(0, atMs - last)
    last = atMs
    paceAt(pace).ms += ms
    for (const reason of reasons)
      whyAt(reason).ms += ms
  }

  return {
    frame(atMs, next, nextReasons) {
      spend(atMs)
      // The frame was due at the pace that was in force, not at the one that it asks for.
      paceAt(pace).frames += 1
      if (next !== pace)
        paceAt(next).entered += 1
      for (const reason of nextReasons) {
        if (!reasons.includes(reason))
          whyAt(reason).rises += 1
      }
      pace = next
      reasons = nextReasons
    },
    parts(more) {
      for (const [name, { calls, ms }] of Object.entries(more)) {
        const part = parts.get(name) ?? parts.set(name, { calls: 0, ms: 0 }).get(name)!
        part.calls += calls
        part.ms += ms
      }
    },
    message(type, ms) {
      const message = messages.get(type) ?? messages.set(type, { count: 0, ms: 0 }).get(type)!
      message.count += 1
      message.ms += ms
    },
    speed(sample) {
      for (const part of ['body', 'face'] as const) {
        const { perSecond, mesh } = sample[part]
        if (!Number.isFinite(perSecond))
          continue
        speeds[part].push(perSecond)
        if (mesh === undefined || perSecond <= SEEN_PX_PER_SECOND)
          continue
        const seen = fastest.get(mesh) ?? fastest.set(mesh, { frames: 0, max: 0 }).get(mesh)!
        seen.frames += 1
        seen.max = Math.max(seen.max, perSecond)
      }
    },
    jump(name) {
      jumps.set(name, (jumps.get(name) ?? 0) + 1)
    },
    finish(atMs, facts) {
      spend(atMs)
      return {
        ...facts,
        seconds: round((atMs - start.atMs) / 1000),
        paces: [...paces].map(([name, value]) => ({ name, ...value, ms: round(value.ms) })),
        why: [...why].slice(0, MOST_NAMES).map(([name, value]) => ({ name, ...value, ms: round(value.ms) })),
        parts: [...parts].slice(0, MOST_NAMES).map(([name, value]) => ({ name, ...value, ms: round(value.ms) })),
        messages: [...messages].map(([name, value]) => ({ name, ...value, ms: round(value.ms) })),
        speeds: (['body', 'face'] as const).filter(part => speeds[part].length > 0).map((name) => {
          const sorted = [...speeds[name]].sort((a, b) => a - b)
          const under = (share: number): number => round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!)
          return { name, frames: sorted.length, median: under(0.5), p90: under(0.9), max: round(sorted.at(-1)!) }
        }),
        fastest: [...fastest].sort(([, a], [, b]) => b.frames - a.frames).slice(0, MOST_WORST).map(([name, value]) => ({ name, frames: value.frames, max: round(value.max) })),
        jumps: [...jumps].sort(([, a], [, b]) => b - a).slice(0, MOST_WORST).map(([name, count]) => ({ name, count })),
      }
    },
  }
}
