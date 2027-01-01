/**
 * When the panel of Raycast comes: she curtsies and greets you. This file decides what she does and says,
 * and keeps the switch of the menu. It sends nothing by itself.
 */

import type { AiriChatState } from '../shared'
import type { Greeting, GreetingSlot } from '../shared/greetings'
import type { Clock, Point, TimerHandle } from './ports'
import type { Performance } from './triggers'

import { GREETING_TIMES, GREETINGS } from '../shared/greetings'

/** What she does with her body. `nod` is also the bow of the head when there is no time for more. */
export type SummonMove = 'curtsy' | 'curtsyLight' | 'nod'

export interface SummonPlan {
  move: SummonMove
  /** The part of the greetings that she picks a line from. Absent: she says nothing and shows no bubble. */
  greet?: GreetingSlot
}

export interface SummonState {
  /** A command, a meeting, or do-not-disturb hides her, or the stage is not there yet. */
  hidden: boolean
  game: boolean
  /** Any quiet reason, such as the switch of her menu. */
  quiet: boolean
  /** She may not be heard: muted, listening to you, or in a meeting that the watchers see. */
  silenced: boolean
  /** Her voice is taken over from Hammerspoon. Without it she greets with her body only. */
  voice: boolean
  posture: 'standing' | 'sitting' | 'held' | 'air'
  /** She is turned far from the front: her side or her back is to you. */
  turned: boolean
  /** She is on a trip to another place, or about to leave. */
  travelling: boolean
  /** She speaks, or the official chat is answering. */
  talking: boolean
}

export const MOVES: Readonly<Record<SummonMove, Performance>> = Object.freeze({
  curtsy: { action: 'curtsy' },
  curtsyLight: { action: 'curtsyLight' },
  nod: { face: 'smile', action: 'nod', holdMs: 1200, plain: true },
})

/** When she looks to the panel: as she comes up again. */
const LOOK_AFTER_MS: Readonly<Record<SummonMove, number>> = Object.freeze({ curtsy: 1000, curtsyLight: 1000, nod: 500 })

function slotOf(before: number | undefined, wall: number): GreetingSlot {
  const hour = new Date(wall).getHours()
  // Late at night the word of care comes before all else.
  if (hour >= GREETING_TIMES.night || hour < GREETING_TIMES.morning)
    return 'night'
  const day = (time: number): string => new Date(time - GREETING_TIMES.morning * 3_600_000).toDateString()
  if (before === undefined || day(before) !== day(wall))
    return 'first'
  if (wall - before >= GREETING_TIMES.longGapMs)
    return 'longAgo'
  return hour < GREETING_TIMES.day ? 'morning' : hour < GREETING_TIMES.evening ? 'day' : 'evening'
}

/**
 * What a call of Raycast gets. `before` is the time of the call before it, by the wall clock. `undefined`:
 * she does nothing at all, and the call does not count.
 */
export function planSummon(state: SummonState, before: number | undefined, wall: number): SummonPlan | undefined {
  // Quiet, she does not react at all.
  if (state.hidden || state.game || state.quiet || state.posture === 'held' || state.posture === 'air')
    return undefined
  if (before !== undefined && wall - before < GREETING_TIMES.repeatMs)
    return { move: 'nod' }
  const soft = state.silenced
  const move: SummonMove = state.travelling || state.turned ? 'nod' : soft ? 'curtsyLight' : 'curtsy'
  if (soft || !state.voice || state.talking)
    return { move }
  return { move, greet: slotOf(before, wall) }
}

/** A line of the part, never the one that she said last. */
export function pickGreeting(slot: GreetingSlot, last: string | undefined, random: () => number): Greeting {
  const lines: readonly Greeting[] = GREETINGS[slot]
  const pool = lines.filter(line => line.ja !== last)
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]!
}

export interface GreetHost {
  clock: Clock
  guard: (name: string, callback: () => void) => () => void
  /** The time of day in milliseconds. */
  wall: () => number
  random: () => number
  state: () => SummonState
  /** She stops what she does of her own and faces the front. */
  attention: () => void
  perform: (performance: Performance) => void
  say: (greeting: Greeting) => void
  /** Whether the official chat answers now. */
  chatState?: () => Promise<AiriChatState>
  /** She looks toward a place on the screen. */
  look: (point: Point) => void
  /** Where the switch is kept. */
  store: { read: () => Promise<string>, write: (text: string) => Promise<void> }
  /** The switch could not be kept. */
  notKept: () => void
}

export class RaycastGreeting {
  /** The switch of her menu. It is on until you turn it off. */
  enabled = true
  private before: number | undefined
  private said: string | undefined
  /** Counts what makes a greeting that is on its way too late. */
  private ticket = 0
  private lookTimer: TimerHandle | undefined
  private disposed = false

  constructor(private readonly host: GreetHost) {}

  async load(): Promise<void> {
    try {
      const value = JSON.parse(await this.host.store.read()) as { on?: unknown }
      if (value.on === false)
        this.enabled = false
    }
    catch {
      // No file yet: the switch is on.
    }
  }

  toggle(): void {
    this.enabled = !this.enabled
    if (!this.enabled)
      this.hush()
    void this.host.store.write(JSON.stringify({ v: 1, on: this.enabled })).catch(() => this.host.notKept())
  }

  /** The panel of Raycast came. `panel` is its middle, in screen points. */
  appeared(panel: Point): void {
    if (!this.enabled || this.disposed)
      return
    const wall = this.host.wall()
    const plan = planSummon(this.host.state(), this.before, wall)
    if (!plan)
      return
    this.before = wall
    this.hush()
    this.host.attention()
    this.host.perform(MOVES[plan.move])
    this.lookTimer = this.host.clock.setTimeout(this.host.guard('summon-look', () => {
      this.lookTimer = undefined
      this.host.look(panel)
    }), LOOK_AFTER_MS[plan.move])
    if (plan.greet)
      this.greet(plan.greet)
  }

  /** Something else is to be said now, such as the line of an opened application: a greeting that waits is dropped. */
  hush(): void {
    this.ticket += 1
    if (this.lookTimer !== undefined)
      this.host.clock.clearTimeout(this.lookTimer)
    this.lookTimer = undefined
  }

  dispose(): void {
    this.disposed = true
    this.hush()
  }

  private greet(slot: GreetingSlot): void {
    const ticket = this.ticket
    const say = (): void => {
      if (ticket !== this.ticket)
        return
      // The answer about the chat took a moment: she looks again at what may have changed.
      const now = this.host.state()
      if (now.hidden || now.game || now.quiet || now.silenced || now.talking)
        return
      const greeting = pickGreeting(slot, this.said, this.host.random)
      this.said = greeting.ja
      this.host.say(greeting)
    }
    if (!this.host.chatState) {
      say()
      return
    }
    let decided = false
    const decide = (state: AiriChatState): void => {
      if (decided)
        return
      decided = true
      this.host.clock.clearTimeout(timer)
      if (state !== 'answering')
        say()
    }
    const timer = this.host.clock.setTimeout(this.host.guard('summon-chat-state', () => decide('unknown')), GREETING_TIMES.chatStateWaitMs)
    void this.host.chatState().then(decide, () => decide('unknown'))
  }
}
