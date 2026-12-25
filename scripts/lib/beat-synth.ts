/**
 * Made-up songs for the tracker of the beat: drums, a bass, a melody, a chord that is held, and noise, played
 * together as in a real song, and also sounds that have no beat at all. Each comes with the times of its
 * beats. Everything comes from a seed, so two runs give the same samples. Nothing is recorded.
 */

export const SAMPLE_RATE = 48_000

export interface Song {
  samples: Float32Array
  /** The times of the beats that one hears, in seconds from the start. */
  beats: number[]
  /** The parts that have a beat, from and to, in seconds. */
  sections: Array<[number, number]>
}

/** One part of a song. `bpm: 0` is a part with no beat. */
export interface Part {
  seconds: number
  bpm: number
  /**
   * `drums`: kick and snare in turn. `floor`: a kick on each beat. `free`: a held chord and a free melody.
   * `broken`: the low drum comes late in each beat, and the others at its start and middle.
   */
  style: 'drums' | 'floor' | 'broken' | 'free' | 'vocals' | 'noise'
}

export interface SongOptions {
  seed?: number
  /** Notes of the melody that come before the first beat, in beats. */
  pickup?: number
  /** The last seconds of the song go down to silence. */
  fadeSeconds?: number
  /** How loud the drums are against the rest, 1 by default. */
  drums?: number
  /** A chord is strummed between the beats, this loud. 1 is louder than the drums. */
  strum?: number
}

function random(seed: number): () => number {
  let state = (seed % 2_147_483_646) + 1
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647
}

export function makeSong(parts: readonly Part[], options: SongOptions = {}): Song {
  const next = random(options.seed ?? 1)
  const between = (min: number, max: number): number => min + next() * (max - min)
  const lead = options.pickup && parts[0]!.bpm > 0 ? options.pickup * 60 / parts[0]!.bpm : 0
  const total = lead + parts.reduce((sum, part) => sum + part.seconds, 0)
  const out = new Float32Array(Math.round(total * SAMPLE_RATE))
  const beats: number[] = []
  const sections: Array<[number, number]> = []

  /** Adds `seconds` of a sound from `at` on. `voice` gets the time since the start of the sound. */
  const add = (at: number, seconds: number, voice: (t: number) => number): void => {
    const from = Math.max(0, Math.round(at * SAMPLE_RATE))
    const to = Math.min(out.length, from + Math.round(seconds * SAMPLE_RATE))
    for (let i = from; i < to; i++)
      out[i]! += voice((i - from) / SAMPLE_RATE)
  }
  const sine = (hz: number, t: number): number => Math.sin(2 * Math.PI * hz * t)
  const soft = (t: number, attack: number): number => Math.min(1, t / attack)

  const drums = options.drums ?? 1
  const kick = (at: number): void => {
    let phase = 0
    add(at, 0.25, (t) => {
      phase += (48 + 90 * Math.exp(-t / 0.03)) / SAMPLE_RATE
      return 0.5 * drums * Math.sin(2 * Math.PI * phase) * Math.exp(-t / 0.09) * soft(t, 0.002)
    })
  }
  const snare = (at: number): void => add(at, 0.2, t => drums * (0.22 * (next() * 2 - 1) * Math.exp(-t / 0.06) + 0.16 * sine(190, t) * Math.exp(-t / 0.04)) * soft(t, 0.002))
  const hat = (at: number, level: number): void => {
    let last = 0
    add(at, 0.06, (t) => {
      const noise = next() * 2 - 1
      const high = noise - last
      last = noise
      return drums * level * high * Math.exp(-t / 0.018)
    })
  }
  const bass = (at: number, seconds: number, hz: number): void => add(at, seconds, t => 0.16 * (sine(hz, t) + 0.35 * sine(hz * 2, t)) * soft(t, 0.012) * Math.exp(-t / 0.5) * soft(seconds - t, 0.02))
  const note = (at: number, seconds: number, hz: number, level = 0.1): void => add(at, seconds, t => level * (sine(hz, t) + 0.4 * sine(hz * 2, t) + 0.2 * sine(hz * 3, t)) * soft(t, 0.025) * Math.exp(-t / 0.9) * soft(seconds - t, 0.04))
  const chord = (at: number, seconds: number, root: number): void => add(at, seconds, t => 0.022 * (sine(root, t) + sine(root * 1.2599, t) + sine(root * 1.4983, t)) * (1 + 0.15 * sine(0.23, t)) * soft(t, 0.4) * soft(seconds - t, 0.4))

  /** A short, bright chord, as a small guitar gives it on the way up. */
  const stab = (at: number, level: number): void => add(at, 0.14, t => level * (0.11 * (sine(523, t) + sine(659, t) + sine(784, t) + 0.6 * sine(1047, t)) + 0.05 * (next() * 2 - 1)) * Math.exp(-t / 0.045) * soft(t, 0.002))

  const SCALE = [392, 440, 494, 587, 659, 784]
  const ROOTS = [55, 73.4, 82.4, 61.7]
  const pitch = (): number => SCALE[Math.floor(next() * SCALE.length)]!

  if (lead > 0) {
    // A pickup: half notes of a melody that lead into the first beat.
    const half = 30 / parts[0]!.bpm
    for (let at = 0; at < lead - 0.01; at += half)
      note(at, half, pitch())
  }

  let start = lead
  for (const part of parts) {
    const end = start + part.seconds
    if (part.style === 'drums' || part.style === 'floor') {
      const beat = 60 / part.bpm
      sections.push([start, end])
      let root = ROOTS[0]!
      for (let n = 0; start + n * beat < end - 0.01; n++) {
        const at = start + n * beat
        const hit = (when: number): number => when + between(-0.005, 0.005)
        beats.push(at)
        if (n % 8 === 0) {
          root = ROOTS[(n / 8) % ROOTS.length]!
          chord(at, Math.min(8 * beat, end - at), root * 4)
        }
        if (part.style === 'floor' || n % 2 === 0)
          kick(hit(at))
        if (n % 2 === 1)
          snare(hit(at))
        hat(hit(at), 0.05)
        hat(hit(at + beat / 2), part.style === 'floor' ? 0.08 : 0.04)
        if (options.strum)
          stab(hit(at + beat / 2), options.strum)
        bass(hit(at), beat * 0.45, root)
        if (next() < 0.35)
          bass(hit(at + beat / 2), beat * 0.35, root * 1.5)
        const roll = next()
        if (roll < 0.45) {
          note(hit(at), beat, pitch())
        }
        else if (roll < 0.75) {
          note(hit(at), beat / 2, pitch())
          note(hit(at + beat / 2), beat / 2, pitch())
        }
        else if (roll < 0.9) {
          note(hit(at + beat / 2), beat, pitch(), 0.08)
        }
      }
    }
    else if (part.style === 'broken') {
      const beat = 60 / part.bpm
      for (let n = 0; start + n * beat < end - 0.01; n++) {
        const at = start + n * beat
        kick(at + beat * 0.79)
        bass(at + beat * 0.79, beat * 0.2, ROOTS[0]!)
        for (const share of [0, 0.5]) {
          snare(at + beat * share)
          stab(at + beat * share, 0.8)
        }
      }
    }
    else if (part.style === 'free') {
      // An interlude: a held chord, and notes at times that keep no beat.
      chord(start, part.seconds, 220)
      chord(start + part.seconds * 0.45, part.seconds * 0.55, 294)
      for (let at = start + 0.2; at < end - 0.5; at += between(0.35, 1.6))
        note(at, between(0.6, 1.8), pitch(), 0.06)
    }
    else if (part.style === 'vocals') {
      // A voice on its own: syllables and breaks of uneven lengths, with a pitch that wavers.
      for (let at = start + 0.1; at < end - 0.4;) {
        const seconds = between(0.09, 0.42)
        const hz = between(170, 340)
        const level = between(0.05, 0.16)
        const waver = between(4, 6)
        let phase = 0
        add(at, seconds, (t) => {
          phase += hz * (1 + 0.02 * sine(waver, t)) / SAMPLE_RATE
          const a = 2 * Math.PI * phase
          return level * (Math.sin(a) + 0.5 * Math.sin(2 * a) + 0.3 * Math.sin(3 * a)) * soft(t, between(0.02, 0.021)) * soft(seconds - t, 0.05)
        })
        if (next() < 0.3)
          add(at, 0.05, () => 0.04 * (next() * 2 - 1))
        at += seconds + (next() < 0.15 ? between(0.4, 1.1) : between(0.01, 0.2))
      }
    }
    else {
      // Rain, a fan, a crowd: noise that grows and falls slowly.
      let low = 0
      add(start, part.seconds, (t) => {
        low += 0.08 * ((next() * 2 - 1) - low)
        return (0.12 * low + 0.01 * (next() * 2 - 1)) * (1 + 0.4 * sine(0.17, t) + 0.3 * sine(0.41, t))
      })
    }
    start = end
  }

  const fade = options.fadeSeconds ?? 0
  for (let i = 0; i < out.length; i++) {
    const left = total - i / SAMPLE_RATE
    out[i] = (out[i]! + 0.004 * (next() * 2 - 1)) * (fade > 0 && left < fade ? (left / fade) ** 2 : 1)
  }
  return { samples: out, beats, sections }
}

export interface Case {
  name: string
  make: () => Song
  /** Her own speech, from and for, in seconds: the watch process does not listen then. */
  hold?: [number, number]
}

const steady = (bpm: number, style: Part['style'] = 'drums', seed = bpm): Case => ({
  name: `steady ${bpm}${style === 'floor' ? ' floor' : ''}`,
  make: () => makeSong([{ seconds: 40, bpm, style }], { seed }),
})

/** The songs that the specs and the gauge both use. */
export const BEAT_CASES: readonly Case[] = [
  steady(70),
  steady(84),
  steady(92),
  steady(104),
  steady(120, 'floor'),
  steady(128, 'floor'),
  steady(140),
  steady(160),
  steady(180),
  { name: 'quiet drums', make: () => makeSong([{ seconds: 40, bpm: 98, style: 'drums' }], { seed: 16, drums: 0.25 }) },
  // The loudest hits are between the beats: what says where the beat is has to be more than loudness.
  { name: 'strums louder than the drums', make: () => makeSong([{ seconds: 40, bpm: 96, style: 'drums' }], { seed: 31, drums: 0.15, strum: 2.5 }) },
  { name: 'strums, barely any drums', make: () => makeSong([{ seconds: 40, bpm: 112, style: 'drums' }], { seed: 34, drums: 0.1, strum: 1.5 }) },
  { name: 'pickup', make: () => makeSong([{ seconds: 40, bpm: 100, style: 'drums' }], { seed: 11, pickup: 1.5 }) },
  { name: 'tempo change', make: () => makeSong([{ seconds: 40, bpm: 96, style: 'drums' }, { seconds: 40, bpm: 118, style: 'drums' }], { seed: 12 }) },
  { name: 'interlude', make: () => makeSong([{ seconds: 30, bpm: 110, style: 'drums' }, { seconds: 10, bpm: 0, style: 'free' }, { seconds: 30, bpm: 110, style: 'drums' }], { seed: 13 }) },
  { name: 'fade out', make: () => makeSong([{ seconds: 40, bpm: 116, style: 'drums' }], { seed: 14, fadeSeconds: 14 }) },
  { name: 'she speaks', make: () => makeSong([{ seconds: 45, bpm: 108, style: 'drums' }], { seed: 15 }), hold: [18, 5] },
]

/** Sounds with no beat: she does not move to any of them. */
export const NO_BEAT_CASES: readonly Case[] = [
  { name: 'vocals only', make: () => makeSong([{ seconds: 40, bpm: 0, style: 'vocals' }], { seed: 21 }) },
  { name: 'vocals only 2', make: () => makeSong([{ seconds: 40, bpm: 0, style: 'vocals' }], { seed: 22 }) },
  // Two voices whose syllables happen to come at nearly even times for a while.
  { name: 'vocals only 3', make: () => makeSong([{ seconds: 45, bpm: 0, style: 'vocals' }], { seed: 601 }) },
  { name: 'vocals only 4', make: () => makeSong([{ seconds: 45, bpm: 0, style: 'vocals' }], { seed: 606 }) },
  { name: 'noise', make: () => makeSong([{ seconds: 40, bpm: 0, style: 'noise' }], { seed: 23 }) },
  // No place of the beat is it for all instruments, so it is better not to move.
  { name: 'broken rhythm', make: () => makeSong([{ seconds: 40, bpm: 81, style: 'broken' }], { seed: 25 }) },
  { name: 'free music', make: () => makeSong([{ seconds: 40, bpm: 0, style: 'free' }], { seed: 24 }) },
]
