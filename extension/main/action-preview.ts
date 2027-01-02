/**
 * The preview of the settings: you ask for one face, action, scene, or move, and she does it on the desktop.
 * This holds what plays, when it is over, and the loop. The layer gives it the way to her.
 *
 * The stage does not tell when something ends, so a timer here does.
 */
import type { PreviewSpeed } from '../shared/performances'
import type { Clock, TimerHandle } from './ports'
import type { PreviewItem } from './preview-catalog'

import { isGesture } from '../shared/performances'
import { previewItem } from './preview-catalog'

/** After one play comes this much quiet, before it counts as over or comes again. */
export const PREVIEW_TAIL_MS = 400
/** A face fades by itself after its time. It comes again only after that, so that each round is seen. */
export const PREVIEW_FACE_TAIL_MS = 900
/** The model of a gesture may still load when it is asked for. */
export const PREVIEW_LOAD_MS = 1200
/** A move to a song needs a beat, and the stage forgets one that is not said again. */
export const PREVIEW_BEAT_MS = 1000
/** The beat of the preview at full speed. The slowest is the slowest that the stage takes. */
export const PREVIEW_PERIOD_MS = 500
const MAX_PERIOD_MS = 2000

export interface PreviewChoice {
  speed: PreviewSpeed
  loop: boolean
}

export interface PreviewRecord {
  name: string
  label: string
}

export interface PreviewStatus {
  playing?: PreviewRecord & { speed: PreviewSpeed, loop: boolean }
  /** How the last one ended, or why it did not play. */
  last?: PreviewRecord & { state: 'done' | 'stopped' | 'no', why?: string }
}

export interface PreviewHost {
  clock: Clock
  guard: (name: string, callback: () => void) => () => void
  /** Why she cannot do this now, in words for the window. */
  refuse: (item: PreviewItem) => string | undefined
  /** She is taken: what she does of her own ends, and nothing of it begins. */
  begin: () => void
  play: (item: PreviewItem, speed: PreviewSpeed) => void
  /** The beat of a move to a song: the next one is `in` milliseconds away. */
  beat: (beat: { in: number, period: number }) => void
  /** What was played ends now. Without this it ends by itself. */
  cut: (item: PreviewItem) => void
  /** She is on her own again. */
  release: (item: PreviewItem) => void
  /** The status changed. */
  changed: () => void
}

interface Run {
  item: PreviewItem
  speed: PreviewSpeed
  loop: boolean
  timer?: TimerHandle
  beatTimer?: TimerHandle
}

export class ActionPreview {
  private run: Run | undefined
  private last: PreviewStatus['last']

  constructor(private readonly host: PreviewHost) {}

  get active(): boolean {
    return this.run !== undefined
  }

  status(): PreviewStatus {
    const run = this.run
    return {
      ...(run ? { playing: { name: run.item.id, label: run.item.label, speed: run.speed, loop: run.loop } } : {}),
      ...(this.last ? { last: this.last } : {}),
    }
  }

  /** What plays now gives way. A name that is not on the list changes nothing. */
  play(id: string, choice: PreviewChoice): void {
    const item = previewItem(id)
    if (!item)
      return
    const why = this.host.refuse(item)
    if (why !== undefined) {
      this.end()
      this.last = { name: item.id, label: item.label, state: 'no', why }
      this.host.changed()
      return
    }
    this.end()
    const run: Run = { item, speed: choice.speed, loop: choice.loop }
    this.run = run
    this.last = undefined
    this.host.begin()
    this.round(run)
    this.host.changed()
  }

  /** The switch of the loop counts for what plays now too. */
  setLoop(loop: boolean): void {
    if (!this.run || this.run.loop === loop)
      return
    this.run.loop = loop
    this.host.changed()
  }

  /** Stops what plays. `why` is for a stop that you did not ask for. Nothing of it comes again. */
  stop(why?: string): void {
    const run = this.end()
    if (!run)
      return
    this.last = { name: run.item.id, label: run.item.label, state: 'stopped', ...(why === undefined ? {} : { why }) }
    this.host.changed()
  }

  /** Cuts what plays, and gives her back. */
  private end(): Run | undefined {
    const run = this.run
    if (!run)
      return undefined
    this.run = undefined
    this.clear(run)
    this.host.cut(run.item)
    this.host.release(run.item)
    return run
  }

  private clear(run: Run): void {
    for (const timer of [run.timer, run.beatTimer]) {
      if (timer !== undefined)
        this.host.clock.clearTimeout(timer)
    }
    run.timer = run.beatTimer = undefined
  }

  private round(run: Run): void {
    this.arm(run)
    this.host.play(run.item, run.speed)
    if (run.item.kind === 'groove')
      this.beat(run, this.host.clock.now())
  }

  /** Sets the time at which this round is over. */
  private arm(run: Run): void {
    const { item, speed } = run
    const loads = item.kind === 'action' && isGesture(item.action)
    const tail = item.kind === 'face' ? PREVIEW_FACE_TAIL_MS : PREVIEW_TAIL_MS
    run.timer = this.host.clock.setTimeout(this.host.guard('preview-round', () => this.over(run)), Math.round(item.ms / speed) + tail + (loads ? PREVIEW_LOAD_MS : 0))
  }

  private over(run: Run): void {
    if (this.run !== run)
      return
    const why = run.loop ? this.host.refuse(run.item) : undefined
    if (run.loop && why === undefined) {
      // A move to a song only goes on: its beat keeps its count, so that she does not jump.
      if (run.item.kind === 'groove')
        this.arm(run)
      else
        this.round(run)
      return
    }
    this.clear(run)
    this.run = undefined
    // A move to a song has no end of its own.
    if (run.item.kind === 'groove' || why !== undefined)
      this.host.cut(run.item)
    this.host.release(run.item)
    this.last = { name: run.item.id, label: run.item.label, state: why === undefined ? 'done' : 'stopped', ...(why === undefined ? {} : { why }) }
    this.host.changed()
  }

  /** Says the beat again and again, on the same count from the start. */
  private beat(run: Run, from: number): void {
    const period = Math.min(MAX_PERIOD_MS, PREVIEW_PERIOD_MS / run.speed)
    const since = this.host.clock.now() - from
    this.host.beat({ in: Math.round((period - since % period) % period), period: Math.round(period) })
    run.beatTimer = this.host.clock.setTimeout(this.host.guard('preview-beat', () => {
      if (this.run === run)
        this.beat(run, from)
    }), PREVIEW_BEAT_MS)
  }
}
