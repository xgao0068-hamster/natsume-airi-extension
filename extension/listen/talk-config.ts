/** The `listen.*` settings of the right ⌥ key and of dictation, with the names and defaults of `listen.lua`. */
export interface TalkConfig {
  /** Seconds that the key is held before she listens. Shorter counts as a tap. */
  hold: number
  /** Seconds that are still recorded after the release. */
  tail: number
  /** Seconds before the press that the recording starts with. */
  pre: number
  /** Seconds after which a hold ends by itself. */
  max: number
  dictate: boolean
  /** Seconds after a tap in which a hold is dictation. */
  dictateGap: number
  liveTip: boolean
  pendingHold: number
  pendingCopiedHold: number
}

export const DEFAULT_TALK_CONFIG: Readonly<TalkConfig> = Object.freeze({
  hold: 0.3,
  tail: 0.25,
  pre: 0.3,
  max: 60,
  dictate: true,
  dictateGap: 0.4,
  liveTip: true,
  pendingHold: 30,
  pendingCopiedHold: 1.6,
})
