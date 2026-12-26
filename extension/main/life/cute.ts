/**
 * The four cute poses of PRO-1351: how often she does each by herself, and when she squats. A number is
 * changed here. Everything here is pure.
 *
 * When each comes:
 * - `cheeks`: now and then in an idle time, as she looks at you (the scene `cupCheeks`).
 * - `rubEye`: the first meeting of a morning (a greeting or a wake), drowsy at night (the scene `sleepyEyes`),
 *   and at your bedtime.
 * - `crouchWatch`: now and then when you have been still for a while. She stands up as you move.
 * - `cheer`: a focus block that is done, and a play of osu! that you pass.
 *
 * None of them comes while she is quiet, which a meeting and a game make her, nor in a meeting that does not.
 * With reduced motion the stage plays the older action of each instead.
 */

import type { ActionName, GestureName } from '../../shared/performances'

import { GESTURES, isCute } from '../../shared/performances'
import { dayPart } from './scenes'

const MINUTE = 60_000

/** The least time between two of one pose, and the most in one day. */
export const CUTE_PACING = Object.freeze({
  cheeks: { cooldownMs: 45 * MINUTE, perDay: 3 },
  rubEye: { cooldownMs: 40 * MINUTE, perDay: 4 },
  crouchWatch: { cooldownMs: 40 * MINUTE, perDay: 4 },
  cheer: { cooldownMs: 10 * MINUTE, perDay: 12 },
} satisfies Partial<Record<GestureName, { cooldownMs: number, perDay: number }>>)

/** She may squat once you have given no input for this long. */
export const CROUCH_STILL_MS = 90_000
/** The chance that she does. It is asked once in each such stretch. */
export const CROUCH_CHANCE = 0.3

function pacingOf(action: string): { cooldownMs: number, perDay: number } | undefined {
  return Object.hasOwn(CUTE_PACING, action) ? CUTE_PACING[action as keyof typeof CUTE_PACING] : undefined
}

/** What she did of the cute poses lately. `wall` is the time of day in milliseconds. */
export class CutePacing {
  private readonly last = new Map<ActionName, number>()
  private day = ''
  private readonly today = new Map<ActionName, number>()
  private morning = ''

  /** Whether she may do it by herself now. Any other action may always be done. */
  ready(action: ActionName, wall: number): boolean {
    const pacing = pacingOf(action)
    if (!pacing)
      return true
    const last = this.last.get(action)
    const today = this.day === new Date(wall).toDateString() ? this.today.get(action) ?? 0 : 0
    return today < pacing.perDay && (last === undefined || wall - last >= pacing.cooldownMs)
  }

  /** Whether the eyes of this morning are still to be rubbed. */
  morningDue(wall: number, hour: number): boolean {
    return dayPart(hour) === 'morning' && this.morning !== new Date(wall).toDateString() && this.ready('rubEye', wall)
  }

  /** She was sent this action, by herself or by hand. */
  count(action: ActionName, wall: number, hour: number): void {
    if (!pacingOf(action))
      return
    const day = new Date(wall).toDateString()
    if (this.day !== day) {
      this.day = day
      this.today.clear()
    }
    this.last.set(action, wall)
    this.today.set(action, (this.today.get(action) ?? 0) + 1)
    if (action === 'rubEye' && dayPart(hour) === 'morning')
      this.morning = day
  }
}

/** What plays in place of a cute pose that is not to be done now. Any other action stays. */
export function olderAction(action: ActionName): ActionName {
  return isCute(action) ? GESTURES[action as keyof typeof CUTE_PACING].fallback : action
}
