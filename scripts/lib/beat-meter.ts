/**
 * The gauge of her dancing: it plays a sound through the same parts that run on the desktop, and measures where
 * her moves land. The sound is cut into the loudness of short pieces as `beats.swift` cuts it, the watch
 * process finds the beat in them (`createBeats`), the main layer chooses her move (`Accompany`), and the stage
 * draws it (`createGroove`). All of it runs on a made-up clock, so a minute of sound takes a moment.
 */
import type { BeatEstimate } from '../../extension/shared/desk'
import type { GrooveState } from '../../extension/main/life/accompany'
import type { Scheduler } from '../../extension/watch/say'

import { Accompany } from '../../extension/main/life/accompany'
import { createGroove } from '../../extension/stage/src/groove'
import { createBeats } from '../../extension/watch/beats'
import { createMarks } from './beat-marks'

const SAMPLE_RATE = 48_000
/** As in `beats.swift`: the pieces, and the pieces in a line. */
const HOP_SAMPLES = 1024
const HOPS_PER_LINE = 4
const HOP_MS = HOP_SAMPLES / SAMPLE_RATE * 1000
const FRAME_MS = 1000 / 60
/** From the step of a frame to the eye: about one refresh of a display and a little. */
export const DISPLAY_MS = 20
/** A line reaches the watch process this long after its last piece. */
const DELIVERY_MS = 5
/** The clock of the run starts here, in milliseconds. */
const START_MS = 1_000_000
/** A landing within this of a beat counts as on it. */
export const ON_BEAT_MS = 45
/** Less than this share of a parameter is not a move that one sees. */
const SEEN = 0.02
/** A move that fades after its beat was lost is still on that beat for this long. */
const FADE_MS = 1500
/** After a part with a beat ends, she may keep it for this long, and lands on the beats that would follow. */
const COAST_S = 4

export interface Line { t: number, hop: number, full: number[], marks: number[][] }

/** The lines of `natsume-beats` for these samples. `t` counts from the first sample, in milliseconds. */
export function sliceSound(samples: Float32Array): Line[] {
  const lines: Line[] = []
  const rounded = (value: number): number => Math.round(value * 100_000) / 100_000
  let sumFull = 0
  let count = 0
  let full: number[] = []
  let marks: number[][] = []
  const mark = createMarks(SAMPLE_RATE)
  let pieces = 0
  for (const sample of samples) {
    sumFull += sample * sample
    if (++count < HOP_SAMPLES)
      continue
    full.push(rounded(Math.sqrt(sumFull / HOP_SAMPLES)))
    sumFull = count = 0
    marks.push(mark(samples.subarray(pieces * HOP_SAMPLES, (pieces + 1) * HOP_SAMPLES)))
    pieces++
    if (full.length === HOPS_PER_LINE) {
      lines.push({ t: (pieces - HOPS_PER_LINE) * HOP_MS, hop: HOP_MS, full, marks })
      full = []
      marks = []
    }
  }
  return lines
}

/** The samples of a WAV file as one channel at 48 kHz. PCM of 16, 24, or 32 bits, and 32-bit floats. */
export function readWav(data: Uint8Array): Float32Array {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const tag = (at: number): string => String.fromCharCode(...data.subarray(at, at + 4))
  if (data.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE')
    throw new Error('not a WAV file')
  let format: { code: number, channels: number, rate: number, bits: number } | undefined
  for (let at = 12; at + 8 <= data.length;) {
    const id = tag(at)
    const size = view.getUint32(at + 4, true)
    const body = at + 8
    if (id === 'fmt ') {
      let code = view.getUint16(body, true)
      // The wide form names its real code at the start of the part after the usual fields.
      if (code === 0xFFFE)
        code = view.getUint16(body + 24, true)
      format = { code, channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) }
    }
    else if (id === 'data' && format) {
      const { code, channels, rate, bits } = format
      const width = bits / 8
      const read = code === 3 && bits === 32
        ? (i: number) => view.getFloat32(i, true)
        : code === 1 && bits === 16
          ? (i: number) => view.getInt16(i, true) / 32_768
          : code === 1 && bits === 24
            ? (i: number) => (view.getUint8(i) | view.getUint8(i + 1) << 8 | view.getInt8(i + 2) << 16) / 8_388_608
            : code === 1 && bits === 32
              ? (i: number) => view.getInt32(i, true) / 2_147_483_648
              : undefined
      if (!read || channels < 1)
        throw new Error(`a WAV file of format ${code} with ${bits} bits is not read`)
      const frames = Math.floor(Math.min(size, data.length - body) / (width * channels))
      const mono = new Float32Array(frames)
      for (let f = 0; f < frames; f++) {
        let sum = 0
        for (let c = 0; c < channels; c++)
          sum += read(body + (f * channels + c) * width)
        mono[f] = sum / channels
      }
      if (rate === SAMPLE_RATE)
        return mono
      const out = new Float32Array(Math.floor(frames * SAMPLE_RATE / rate))
      for (let i = 0; i < out.length; i++) {
        const at48 = i * rate / SAMPLE_RATE
        const from = Math.floor(at48)
        out[i] = mono[from]! + ((mono[from + 1] ?? mono[from]!) - mono[from]!) * (at48 - from)
      }
      return out
    }
    at = body + size + (size % 2)
  }
  throw new Error('a WAV file with no sound in it')
}

export interface RunOptions {
  /** How late the output device is. The line says it, and you hear the beat that much later. */
  latencyMs?: number
  /** How late a line may be marked, at random: the clock of a busy Mac. */
  jitterMs?: number
  /** Her own speech, from and for, in seconds. */
  hold?: [number, number]
  seed?: number
}

export interface Landing {
  /** When it is seen, in seconds from the start of the sound. */
  at: number
  what: 'side' | 'up'
}

export interface Run {
  seconds: number
  /** What the watch process told, with the time of the telling. */
  told: Array<{ at: number, beat: BeatEstimate | undefined }>
  landings: Landing[]
  /** The extremes of the tilt of her head in a move from side to side. */
  heads: number[]
  /** For each frame: whether a beat was kept, and whether a move showed. */
  frames: Array<{ at: number, kept: boolean, moved: boolean }>
}

interface Timer { at: number, order: number, run: () => void }

/** Plays the sound to her and notes what she does. */
export function runSound(samples: Float32Array, options: RunOptions = {}): Run {
  // Start the request one second before the first sample. The gauge measures time from audible input.
  let now = START_MS - 1000
  let order = 0
  const timers = new Set<Timer>()
  const after = (ms: number, run: () => void): Timer => {
    const timer = { at: now + Math.max(0, ms), order: order++, run }
    timers.add(timer)
    return timer
  }
  let seed = (options.seed ?? 5) + 1
  const random = (): number => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647
  let shuffle = 1234
  const chance = (): number => (shuffle = (shuffle * 16_807) % 2_147_483_647) / 2_147_483_647

  const seconds = samples.length / SAMPLE_RATE
  const told: Run['told'] = []
  let kept = false
  let listener: ((line: string) => void) | undefined

  const time: Scheduler = {
    now: () => now / 1000,
    after: (delay, run) => {
      const timer = after(delay * 1000, run)
      return () => timers.delete(timer)
    },
  }
  const groove = createGroove()
  const accompany = new Accompany({
    clock: {
      now: () => now,
      setTimeout: (run, delay) => after(delay, run),
      clearTimeout: timer => timers.delete(timer as Timer),
    },
    guard: (_name, run) => run,
    random,
    still: () => false,
    osuStill: () => false,
    sitting: () => false,
    inward: () => -1,
    groove: (state: GrooveState) => groove.set(state),
    listenBeats: on => beats.want(on),
    keepBeat: beat => groove.sync(beat, now),
    playing: () => {},
    facing: () => {},
    perform: () => {},
    glance: () => {},
    bubble: () => {},
    hideBubble: () => {},
    goHome: () => {},
  })
  const beats = createBeats({
    time,
    listen: (onLine, ended) => {
      listener = onLine
      after(0, () => onLine('{"kind":"permission","granted":true}'))
      return () => {
        if (listener === onLine)
          listener = undefined
        ended()
      }
    },
    check: async () => undefined,
    beat: (beat) => {
      kept = beat !== undefined
      told.push({ at: (now - START_MS) / 1000, beat })
      accompany.beat(beat)
    },
    state: () => {},
  })

  accompany.song('start')
  now = START_MS
  for (const line of sliceSound(samples)) {
    const end = line.t + line.full.length * line.hop
    const t = START_MS + line.t + chance() * (options.jitterMs ?? 0)
    after(end + DELIVERY_MS, () => listener?.(JSON.stringify({ kind: 'sound', ...line, t, ...(options.latencyMs ? { latency: options.latencyMs } : {}) })))
  }
  if (options.hold) {
    const [from, length] = options.hold
    after(from * 1000, () => beats.hold(length * 1000))
  }

  const landings: Landing[] = []
  const heads: number[] = []
  const frames: Run['frames'] = []
  const signals = { side: [] as number[], up: [] as number[], head: [] as number[] }
  for (let step = 0; step * FRAME_MS < seconds * 1000; step++) {
    const frameAt = START_MS + step * FRAME_MS
    for (;;) {
      let due: Timer | undefined
      for (const timer of timers) {
        if (timer.at <= frameAt && (!due || timer.at < due.at || (timer.at === due.at && timer.order < due.order)))
          due = timer
      }
      if (!due)
        break
      timers.delete(due)
      now = Math.max(now, due.at)
      due.run()
    }
    now = frameAt
    const { values, body } = groove.step(now)
    // A full transfer reaches the hip limit. Detect the requested peak
    // before the support limit flattens its tip at the strongest accents.
    const side = (body.shift ?? 0) / 6.5
    const up = values.headY ?? 0
    signals.side.push(Math.abs(side))
    signals.up.push(Math.abs(up))
    signals.head.push(Math.abs(values.headZ ?? 0))
    frames.push({ at: step * FRAME_MS / 1000, kept, moved: Math.abs(side) > SEEN || Math.abs(up) > SEEN })
  }
  accompany.dispose()
  beats.stop()

  /** The tops of a signal that one sees, each placed between the frames by the curve through three of them. */
  const tops = (signal: number[], least: number, found: (seconds: number) => void): void => {
    for (let i = 9; i < signal.length - 9; i++) {
      const value = signal[i]!
      if (value < least || signal[i - 1]! >= value || signal.slice(i + 1, i + 10).some(other => other > value) || signal.slice(i - 9, i).some(other => other > value))
        continue
      const curve = signal[i - 1]! - 2 * value + signal[i + 1]!
      const shift = curve < 0 ? 0.5 * (signal[i - 1]! - signal[i + 1]!) / curve : 0
      found(((i + shift) * FRAME_MS + DISPLAY_MS) / 1000)
    }
  }
  tops(signals.side, 0.04, at => landings.push({ at, what: 'side' }))
  tops(signals.up, 0.06, at => landings.push({ at, what: 'up' }))
  tops(signals.head, 0.04, at => heads.push(at))
  landings.sort((a, b) => a.at - b.at)
  return { seconds, told, landings, heads, frames }
}

export interface Score {
  landings: number
  /** The 90th percentile of the distance from a landing to a beat, in milliseconds. */
  p90: number
  /** The share of the landings within `ON_BEAT_MS` of a beat. */
  onBeat: number
  /** The share of the landings nearer to the middle between two beats than to either of them. */
  halfBeat: number
  /** How late the landings are in the middle, in milliseconds: below 0 when they come early. */
  median: number
  /** The share of the time with a beat in which she kept one. */
  locked: number
  /** From the first beat to the first beat that was told, in seconds. */
  lockAfter: number
  /** How long she moved with no beat kept, in seconds. */
  blind: number
  /** How long a beat was told at all, in seconds. */
  told: number
  /** How long a move showed, in seconds. */
  moved: number
  /** How much later the head lands than the body from side to side, in milliseconds. */
  headLag: number
}

const percentile = (list: readonly number[], share: number): number => {
  const sorted = [...list].sort((a, b) => a - b)
  return sorted.length === 0 ? Number.NaN : sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)]!
}

/** The beats with those halfway between them left out: where she may land, as you hear them. */
export function scoreRun(run: Run, beats: readonly number[], sections: ReadonlyArray<[number, number]>, latencyMs = 0): Score {
  const late = latencyMs / 1000
  const heard = beats.map(beat => beat + late)
  // Where the beat would go on after each part: a landing there is measured against that.
  for (const [from, to] of sections) {
    const inside = beats.filter(beat => beat >= from && beat < to)
    const last = inside.at(-1)
    if (last === undefined || inside.length < 2)
      continue
    const step = (last - inside[0]!) / (inside.length - 1)
    const next = beats.find(beat => beat > last + step / 2) ?? Infinity
    for (let at = last + step; at < Math.min(next - step / 2, last + COAST_S); at += step)
      heard.push(at + late)
  }
  heard.sort((a, b) => a - b)
  const usual = percentile(heard.slice(1).map((beat, i) => beat - heard[i]!), 0.5)
  /** From the nearest beat to the landing, in milliseconds, and whether it is nearer the middle to the next. */
  const miss = (at: number): { by: number, half: boolean } => {
    let near = 0
    while (near + 1 < heard.length && Math.abs(heard[near + 1]! - at) <= Math.abs(heard[near]! - at))
      near++
    const by = at - (heard[near] ?? Infinity)
    const other = heard[by < 0 ? near - 1 : near + 1]
    // Across a part with no beat, the next one says nothing of how far apart they are.
    const gap = other === undefined || Math.abs(other - heard[near]!) > 2.5 * usual ? usual : Math.abs(other - heard[near]!)
    return { by: by * 1000, half: Math.abs(by) > 0.3 * gap && Math.abs(by) < 0.7 * gap }
  }
  const misses = run.landings.map(landing => miss(landing.at))
  const errors = misses.map(item => Math.abs(item.by))
  const inSection = (at: number): boolean => sections.some(([from, to]) => at >= from && at < to)
  const beatFrames = run.frames.filter(frame => inSection(frame.at))
  const first = run.told.find(item => item.beat !== undefined)
  let lostAt = -Infinity
  let was = false
  let blind = 0
  let told = 0
  let moved = 0
  for (const frame of run.frames) {
    if (was && !frame.kept)
      lostAt = frame.at
    was = frame.kept
    if (frame.kept)
      told += FRAME_MS / 1000
    if (frame.moved)
      moved += FRAME_MS / 1000
    if (frame.moved && !frame.kept && (frame.at - lostAt) * 1000 > FADE_MS)
      blind += FRAME_MS / 1000
  }
  const lags = run.landings.filter(landing => landing.what === 'side').flatMap((landing) => {
    const head = run.heads.reduce((best, at) => Math.abs(at - landing.at) < Math.abs(best - landing.at) ? at : best, Infinity)
    return Math.abs(head - landing.at) < 0.4 ? [(head - landing.at) * 1000] : []
  })
  return {
    landings: errors.length,
    p90: percentile(errors, 0.9),
    onBeat: errors.length === 0 ? Number.NaN : errors.filter(error => error <= ON_BEAT_MS).length / errors.length,
    halfBeat: errors.length === 0 ? Number.NaN : misses.filter(item => item.half).length / errors.length,
    median: percentile(misses.map(item => item.by), 0.5),
    locked: beatFrames.length === 0 ? Number.NaN : beatFrames.filter(frame => frame.kept).length / beatFrames.length,
    lockAfter: first && heard.length > 0 ? first.at - heard[0]! : Number.NaN,
    blind,
    told,
    moved,
    headLag: percentile(lags, 0.5),
  }
}

/** With no beats given: how well what was told agrees with itself. */
export function consistency(run: Run): { locked: number, steps: number[], periods: number[] } {
  const steps: number[] = []
  const periods: number[] = []
  let last: { at: number, beat: BeatEstimate } | undefined
  for (const item of run.told) {
    if (item.beat && last) {
      // Where the beat told before puts a strong one, against where this one puts it.
      const round = item.beat.period * 2
      const before = (last.at * 1000 + last.beat.in - item.at * 1000 - item.beat.in) % round
      steps.push(Math.abs(((before + round * 1.5) % round) - round / 2))
    }
    if (item.beat)
      periods.push(item.beat.period)
    last = item.beat ? { at: item.at, beat: item.beat } : undefined
  }
  return { locked: run.frames.filter(frame => frame.kept).length / Math.max(1, run.frames.length), steps, periods }
}

/** The times of the beats of a file of labels: one time in seconds at the start of each line. */
export function parseBeats(text: string): { beats: number[], sections: Array<[number, number]> } {
  const beats = text.split('\n').map(line => Number.parseFloat(line.trim().split(/[\s,;]+/)[0] ?? '')).filter(Number.isFinite).sort((a, b) => a - b)
  const gaps = beats.slice(1).map((beat, i) => beat - beats[i]!)
  const usual = percentile(gaps, 0.5)
  const sections: Array<[number, number]> = []
  let from = beats[0]
  for (let i = 1; i <= beats.length; i++) {
    // A break of more than two and a half beats is a part with no beat.
    if (i === beats.length || beats[i]! - beats[i - 1]! > 2.5 * usual) {
      if (from !== undefined && beats[i - 1]! > from)
        sections.push([from, beats[i - 1]!])
      from = beats[i]
    }
  }
  return { beats, sections }
}
