/**
 * Plays one scene, step after step. Something else can take her for a moment: the scene then goes on with the
 * step that it was at, when that is at most `RESUME_WITHIN_MS` later, and else it is dropped. A nap goes round
 * and is never dropped for that.
 */

import type { Clock, TimerHandle } from '../ports'
import type { Scene, Step } from './scenes'

export const RESUME_WITHIN_MS = 3000

export interface RunnerHost {
  clock: Clock
  guard: (name: string, callback: () => void) => () => void
  /** Shows one step. */
  perform: (step: Step) => void
  /** She faces the front again: after the last step, on a cancel, and while something else has her. */
  front: () => void
}

interface Run {
  scene: Scene
  index: number
  loop: boolean
  onDone: (() => void) | undefined
  /** When something else took her. */
  pausedAt?: number
  resumeAt: number
  /** She is held or in the air: nothing goes on until she is down. */
  held: boolean
}

export class SceneRunner {
  private run: Run | undefined
  private timer: TimerHandle | undefined

  constructor(private readonly host: RunnerHost) {}

  /** The name of the scene that runs or waits to go on. */
  get running(): string | undefined {
    return this.run?.scene.name
  }

  start(scene: Scene, options: { loop?: boolean, onDone?: () => void } = {}): void {
    this.cancel()
    this.run = { scene, index: 0, loop: options.loop === true, onDone: options.onDone, resumeAt: 0, held: false }
    this.step()
  }

  cancel(): void {
    this.clear()
    if (!this.run)
      return
    this.run = undefined
    this.host.front()
  }

  /** Something else has her until `until`. */
  interrupt(until: number): void {
    const run = this.run
    if (!run)
      return
    if (run.pausedAt === undefined) {
      run.pausedAt = this.host.clock.now()
      this.host.front()
    }
    run.resumeAt = Math.max(run.resumeAt, until)
    this.clear()
    if (!run.loop && run.resumeAt - run.pausedAt > RESUME_WITHIN_MS) {
      this.run = undefined
      return
    }
    if (!run.held)
      this.arm(run.resumeAt - this.host.clock.now())
  }

  /** She is picked up. */
  hold(): void {
    const run = this.run
    if (!run)
      return
    this.interrupt(this.host.clock.now())
    if (this.run)
      this.run.held = true
    this.clear()
  }

  /** She is down again. */
  release(): void {
    const run = this.run
    if (!run?.held)
      return
    run.held = false
    const now = this.host.clock.now()
    this.interrupt(Math.max(run.resumeAt, now))
  }

  private clear(): void {
    if (this.timer !== undefined)
      this.host.clock.clearTimeout(this.timer)
    this.timer = undefined
  }

  private arm(ms: number): void {
    this.timer = this.host.clock.setTimeout(this.host.guard('scene-step', () => {
      this.timer = undefined
      this.next()
    }), Math.max(0, ms))
  }

  private step(): void {
    const run = this.run
    if (!run)
      return
    const step = run.scene.steps[run.index]!
    // Armed first: a step that throws does not leave the scene without its next one.
    this.arm(step.ms)
    this.host.perform(step)
  }

  private next(): void {
    const run = this.run
    if (!run)
      return
    if (run.pausedAt !== undefined) {
      delete run.pausedAt
      this.step()
      return
    }
    run.index += 1
    if (run.index >= run.scene.steps.length) {
      if (!run.loop) {
        this.run = undefined
        this.host.front()
        run.onDone?.()
        return
      }
      run.index = 0
    }
    this.step()
  }
}
