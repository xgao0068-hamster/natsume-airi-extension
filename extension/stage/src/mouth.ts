import { clamp } from './geometry'

/**
 * The mouth opening while she speaks, from 0 (closed) to 1.
 *
 * The official channel sends no sound level, so the stage cannot follow the real voice. It opens and
 * closes the mouth on a fixed rhythm for the time that the main layer announces. The rhythm is a
 * little irregular, so that it does not look like a loop. The mouth eases in and out at the ends.
 * It is a stand-in and does not claim to match the words.
 */

const attackMs = 90
const releaseMs = 140
const syllablePeriodMs = 185
const wobblePeriodMs = 740

/**
 * @param elapsedMs - Milliseconds since the speech started.
 * @param durationMs - How long the speech lasts.
 */
export function mouthOpenAt(elapsedMs: number, durationMs: number): number {
  if (!(durationMs > 0) || !(elapsedMs >= 0) || elapsedMs >= durationMs)
    return 0

  const envelope = clamp(Math.min(elapsedMs / attackMs, (durationMs - elapsedMs) / releaseMs), 0, 1)
  const syllable = 0.5 - 0.5 * Math.cos((2 * Math.PI * elapsedMs) / syllablePeriodMs)
  const wobble = 0.65 + 0.3 * Math.sin((2 * Math.PI * elapsedMs) / wobblePeriodMs + 1.3)
  return clamp(envelope * syllable * wobble, 0, 1)
}
