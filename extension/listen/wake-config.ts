/**
 * The `listen.*` settings of the microphone, the name call, and the voiceprint, with the names and the
 * defaults of `listen.lua` and `extension/settings/schema.json`. The command screen is not ported, so its
 * settings (`wakeIdle`, `wakeMax`, `wakeReply`, `wakeHide`) are not read.
 */
export type WakeSense = 'high' | 'mid' | 'low'

export interface WakeConfig {
  /** The name call is on. */
  wake: boolean
  wakeSense: WakeSense
  /** Blank frames after the word before it counts (`--frames`). */
  wakeFrames: number
  /** The sentence must start with a wake word. */
  wakeCheck: boolean
  /** A pause of this many seconds ends the sentence. */
  wakeEnd: number
  /** Only the name, and nothing for this long: the line about the launcher. */
  wakeName: number
  /** The longest sentence after the name, in seconds. */
  wakeHear: number
  /** The share of the volume while you speak after the name. 1: it stays. */
  wakeDuck: number
  voiceprint: boolean
  voiceprintMin: number
  /** Echo cancellation. */
  aec: boolean
}

export const DEFAULT_WAKE_CONFIG: Readonly<WakeConfig> = Object.freeze({
  wake: true,
  wakeSense: 'low',
  wakeFrames: 1,
  wakeCheck: true,
  wakeEnd: 1,
  wakeName: 1.5,
  wakeHear: 20,
  wakeDuck: 1,
  voiceprint: true,
  voiceprintMin: 0.3,
  aec: true,
})

/** A lower threshold hears the word more easily, and a higher score leans towards it (`wake.lua`). */
export const SENSE: Readonly<Record<WakeSense, { threshold: number, score: number }>> = Object.freeze({
  high: { threshold: 0.15, score: 2 },
  mid: { threshold: 0.25, score: 1.5 },
  low: { threshold: 0.3, score: 1 },
})
