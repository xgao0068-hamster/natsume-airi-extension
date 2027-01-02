import type { FaceName } from '../shared'
import type { TimerHandle } from './ports'
import type { AssistantMessage } from './channel-client'
import type { ReactionState, ReactionStep } from './reactions'
import { guardClock } from './guard'
import { ChatReader } from './chat-reading'
import { logLine } from './ports'
import { canStartFace, freshReactionState, planAnswer, planToolCall } from './reactions'
import type { Speech } from './speech'
import { PRIORITY } from './triggers'

import { MainLayerLife } from './main-layer-life'

/** The reaction to an answer of the chat: her faces, her mouth, the bubble, and reading it aloud. */
export abstract class MainLayerReaction extends MainLayerLife {
  private reaction: ReactionState = freshReactionState()
  private speechTimer: TimerHandle | undefined
  /** The later faces of a long answer. */
  private faceTimers: TimerHandle[] = []

  /** The answers of the chat are read aloud by her voice. */
  protected startReader(speech: Speech): void {
    const ports = this.deps.chatReading
    if (!ports)
      return
    const clock = guardClock(this.deps.clock, this.guard, 'chat-reading-timer')
    this.reader = new ChatReader({
      ...ports,
      clock,
      logger: this.deps.logger,
      host: {
        allowed: () => this.mayRead(),
        bubbleMark: () => speech.bubbleMark,
        lineMark: () => speech.lineMark,
        say: (bubble, japanese, mark, waitMs, done) => speech.read(bubble, japanese, mark, waitMs, done),
        stop: () => speech.stopReading(),
        ...(this.deps.readOfficialChatState ? { chatState: this.deps.readOfficialChatState } : {}),
      },
    })
  }

  /** An answer may be read aloud now. Without settings that were moved here and read, the switch is off. */
  private mayRead(): boolean {
    return !this.disposed && this.readAnswers === true && !this.quiet && !this.inGame && this.effectiveVisible()
      && this.speech !== undefined && !this.speech.silenced && this.speech.taken().includes('voice')
  }

  /** A stop from outside leaves the mouth of an answer alone. */
  protected stopControlSpeech(): void {
    if (this.speechSource !== 'control')
      return
    this.clearSpeechTimer()
    this.postToStage({ v: 1, type: 'speech.stop' })
  }

  protected clearSpeechTimer(): void {
    if (this.speechTimer !== undefined)
      this.deps.clock.clearTimeout(this.speechTimer)
    this.speechTimer = undefined
    this.speechSource = undefined
    this.director.setSpeaking(false)
  }

  protected clearFaceTimers(): void {
    for (const timer of this.faceTimers.splice(0))
      this.deps.clock.clearTimeout(timer)
  }

  /** The face of an answer. A later one of the same answer comes after `afterMs`. */
  private answerFace(name: FaceName, afterMs: number | undefined, deferredFirst = false): void {
    const show = () => {
      // A cancelled timer or a face declined by the director must not start a gap.
      const now = this.deps.clock.now()
      if (deferredFirst && !canStartFace(this.reaction, name, now))
        return
      const played = this.director.play({ face: name }, PRIORITY.desktop)
      if (played && deferredFirst) {
        this.reaction.lastFaceAt = now
        this.reaction.lastFace = name
      }
    }
    if (afterMs === undefined)
      show()
    else
      this.faceTimers.push(this.deps.clock.setTimeout(this.guard('answer-face', () => void show()), afterMs))
  }

  /**
   * Stops the mouth and forgets the turn. A bubble that is shown goes on until its time ends.
   * With `keepControlSpeech`, a mouth that a `speak` command started goes on.
   */
  protected resetReaction(keepControlSpeech = false): void {
    this.reaction = freshReactionState()
    this.clearFaceTimers()
    this.reader?.cancel()
    if (keepControlSpeech && this.speechSource === 'control')
      return
    this.clearSpeechTimer()
    if (this.stageReady && this.window && !this.window.isDestroyed())
      this.postToStage({ v: 1, type: 'speech.stop' })
  }

  protected runReaction(steps: readonly ReactionStep[], source: 'answer' | 'control' = 'answer'): void {
    for (const step of steps) {
      switch (step.kind) {
        case 'expression':
          this.answerFace(step.name, step.afterMs, step.deferredFirst)
          break
        case 'trigger':
          if (step.afterMs === undefined)
            this.director.trigger(step.name)
          else
            this.faceTimers.push(this.deps.clock.setTimeout(this.guard('answer-wait', () => void this.director.trigger(step.name)), step.afterMs))
          break
        case 'bubble':
          this.postToStage({ v: 1, type: 'bubble.show', text: step.text, ttlMs: step.ttlMs })
          break
        case 'speech':
          this.postToStage({ v: 1, type: 'speech.start', durationMs: step.durationMs })
          // The stage stops the mouth by itself at the end. This stop is for the case that it misses it.
          this.clearSpeechTimer()
          this.speechSource = source
          this.director.setSpeaking(true)
          this.speechTimer = this.deps.clock.setTimeout(() => {
            this.speechTimer = undefined
            this.speechSource = undefined
            this.director.setSpeaking(false)
            this.postToStage({ v: 1, type: 'speech.stop' })
          }, step.durationMs)
      }
    }
  }

  protected handleAssistantMessage({ text, id }: AssistantMessage): void {
    if (this.disposed || this.quiet || !this.window)
      return
    // Only counts and names go to the log. The text does not.
    const steps = planAnswer(this.reaction, text, this.deps.clock.now())
    this.deps.logger.info(logLine('chat-message', {
      chars: text.length,
      repeated: steps.length === 0,
      face: steps.find(step => step.kind === 'expression')?.name ?? 'none',
    }))
    if (steps.length === 0)
      return
    this.director.attend()
    this.clearFaceTimers()
    // The same answer is read one time. It is shown as before, and the reading that may run is left alone.
    if (this.reader?.repeated(id)) {
      this.runReaction(this.speech?.speaking ? steps.filter(step => step.kind !== 'speech') : steps)
      return
    }
    // A new answer: the reading of the old one stops.
    this.reader?.cancel()
    const bubble = steps.find(step => step.kind === 'bubble')?.text
    if (!this.reader || bubble === undefined || !this.mayRead()) {
      this.runReaction(steps)
      return
    }
    // Her mouth goes with the real sound, and not with the guess from the characters.
    if (this.speechSource === 'answer') {
      this.clearSpeechTimer()
      this.postToStage({ v: 1, type: 'speech.stop' })
    }
    this.runReaction(steps.filter(step => step.kind !== 'speech'))
    this.reader.read(bubble, text, () => {
      if (!this.disposed && !this.quiet)
        this.runReaction(steps.filter(step => step.kind === 'speech'))
    })
  }

  protected handleToolCall(): void {
    if (this.disposed || this.quiet || !this.window)
      return
    // A tool call is a part of a new turn.
    this.reader?.cancel()
    this.director.attend()
    const steps = planToolCall(this.reaction, this.deps.clock.now())
    this.deps.logger.info(logLine('chat-tool-call', { shown: steps.length > 0 }))
    this.runReaction(steps)
    if (steps.length > 0)
      this.director.trigger('think')
  }
}
