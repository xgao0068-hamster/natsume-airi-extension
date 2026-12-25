/**
 * One turn of speech (`natsume-listen/turn.lua`): idle → listen → think → process, speak, or confirm →
 * idle. Events and reactions go on to her body. A turn that stays in think, process, or speak without
 * news is taken back.
 */
import type { Scheduler } from '../watch/say'

export type Phase = 'idle' | 'listen' | 'think' | 'process' | 'speak' | 'confirm'

export interface ReactOptions {
  feedback?: string
}

/** Her body: the poses of a turn and her reactions. */
export interface TurnSink {
  turn: (event: string, payload?: unknown) => void
  react: (kind: string, line?: string, options?: ReactOptions) => void
}

export interface TurnDeps {
  time: Scheduler
  sink: TurnSink
  log: (event: string, fields: Record<string, unknown>) => void
  /** `listen.turnMax`, in seconds. 0 means no limit. */
  maxSeconds: () => number
}

const NEXT: Readonly<Record<string, Phase>> = {
  listen_start: 'listen',
  listen_end: 'think',
  task_started: 'process',
  reply_ready: 'speak',
  confirm_needed: 'confirm',
  confirm_yes: 'process',
  task_ok: 'idle',
  task_failed: 'idle',
  reply_end: 'idle',
  cancel: 'idle',
  confirm_no: 'idle',
  recognition_failed: 'idle',
}
/** The reactions that end a turn. */
const ENDS = new Set(['success', 'failure', 'unclear', 'cancel'])
/** `confirm` waits for the user and `listen` hears the user: neither has a limit. */
const WATCHED = new Set<Phase>(['think', 'process', 'speak'])

export class Turn {
  private readonly deps: TurnDeps
  private phase: Phase = 'idle'
  /** The way the turn came in: `key`, `dictation`, or `wake`. */
  private source: string | undefined
  private since = 0
  private stop: (() => void) | undefined

  constructor(deps: TurnDeps) {
    this.deps = deps
  }

  private watch(): void {
    this.stop?.()
    this.stop = undefined
    const seconds = this.deps.maxSeconds()
    const at = this.phase
    if (!WATCHED.has(at) || seconds <= 0)
      return
    this.stop = this.deps.time.after(seconds, () => {
      this.stop = undefined
      if (this.phase !== at)
        return
      this.deps.log('turn.stuck', { phase: at, source: this.source, seconds })
      this.rest()
      this.deps.sink.turn('cancel')
    })
  }

  private rest(): void {
    this.phase = 'idle'
    this.source = undefined
  }

  event(event: string, payload?: unknown, from?: string): void {
    if (event === 'listen_start') {
      if (this.phase !== 'idle' && this.phase !== 'listen')
        this.deps.log('turn.unfinished', { phase: this.phase, source: this.source, next: from })
      this.source = from ?? this.source
    }
    else if (from !== undefined) {
      this.source = from
    }
    const next = NEXT[event]
    if (next) {
      this.phase = next
      this.since = this.deps.time.now()
    }
    if (this.phase === 'idle')
      this.source = undefined
    this.watch()
    this.deps.sink.turn(event, payload)
  }

  react(kind: string, line?: string, options?: ReactOptions): void {
    this.seen(kind)
    this.deps.sink.react(kind, line, options)
  }

  /** A reaction that another part made: an ending one ends the turn here too. */
  seen(kind: string): void {
    if (ENDS.has(kind) && this.phase !== 'idle') {
      this.rest()
      this.watch()
    }
  }

  current(): { phase: Phase, source: string | undefined, seconds: number } {
    const seconds = this.phase === 'idle' ? 0 : Math.floor(this.deps.time.now() - this.since)
    return { phase: this.phase, source: this.source, seconds }
  }
}
