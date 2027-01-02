/**
 * Her voice, as the main layer sees it: it shows the bubble of a line, asks the voice process for the
 * sound, moves the mouth while the sound is heard, and tells the subscriber. No sound is made here.
 *
 * The text of a line and the name of an application are never logged.
 */
import type { ControlCommand, VoiceEvent } from '../shared'
import type { ReadingEnd } from './chat-reading'
import type { MovedItem } from './moved'
import type { Clock, Logger } from './ports'
import type { SpawnVoice, VoiceEventMessage } from './voice-child'

import { LIMITS } from '../shared'
import { GREETING_TIMES } from '../shared/greetings'
import { logLine } from './ports'
import { VoiceSupervisor } from './voice-child'

/** The settings of the voice that are kept between two runs, so they hold without Hammerspoon too. */
export interface VoiceSettings {
  muted: boolean
  engine: 'fish' | 'sovits'
  vary: boolean
  timeoutS: number
  sovitsRoot?: string
}

export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = Object.freeze({ muted: false, engine: 'fish', vary: true, timeoutS: 8 })

export function parseVoiceSettings(text: string): VoiceSettings {
  const out: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS }
  try {
    const value = JSON.parse(text) as Record<string, unknown>
    if (typeof value.muted === 'boolean')
      out.muted = value.muted
    if (value.engine === 'fish' || value.engine === 'sovits')
      out.engine = value.engine
    if (typeof value.vary === 'boolean')
      out.vary = value.vary
    if (typeof value.timeoutS === 'number' && value.timeoutS >= 1 && value.timeoutS <= 60)
      out.timeoutS = value.timeoutS
    if (typeof value.sovitsRoot === 'string' && value.sovitsRoot.length <= 1024)
      out.sovitsRoot = value.sovitsRoot
  }
  catch {
    // The defaults.
  }
  return out
}

/** Whether the switch "out loud" was ever stored here. */
export function hasStoredMute(text: string): boolean {
  try {
    return typeof (JSON.parse(text) as { muted?: unknown } | null)?.muted === 'boolean'
  }
  catch {
    return false
  }
}

export interface SpeechOptions {
  clock: Clock
  logger: Logger
  moved: ReadonlySet<MovedItem>
  /** Without it, the voice is not taken over. */
  spawn?: SpawnVoice
  /** Its process answered for the first time: her voice is there. */
  available?: () => void
  /** Its process failed for good. */
  gaveUp?: () => void
  settings?: { read: () => Promise<string>, write: (text: string) => Promise<void> }
  bubble: (text: string, ttlMs?: number, through?: boolean) => void
  mouth: (durationMs: number) => void
  stopMouth: () => void
  publish: (event: VoiceEvent) => void
}

interface Line {
  /** The number that the sender gave. 0: a line of the extension itself. */
  sender: number
  text: string
  aboutMeeting: boolean
  /** Only for a reading of an answer of the chat. It is told how the line ended. */
  done?: (end: ReadingEnd) => void
}

/** The line that she says when Raycast opened an application, as `raycast-open.lua` had it. */
export const openedLine = (name: string): string => `打开 ${name} 了。`

export class Speech {
  private muteKnown = false
  private supervisor: VoiceSupervisor | undefined
  private settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS }
  private readonly lines = new Map<number, Line>()
  private count = 0
  private bubbles = 0
  /** The line whose bubble is up, and the line whose sound moves the mouth. */
  private bubbleOf: number | undefined
  private mouthOf: number | undefined
  private listening = false
  /** The listening of this extension records you now. */
  private ownRecording = false
  private meeting = false
  /** The meeting that the desktop watchers of this extension see. */
  private seenMeeting = false
  private appHoldUntil = 0
  private appWatch = false

  constructor(private readonly options: SpeechOptions) {}

  async start(): Promise<void> {
    const { moved, spawn } = this.options
    if (!moved.has('voice') || !spawn)
      return
    try {
      const text = await this.options.settings?.read()
      if (text !== undefined) {
        this.settings = parseVoiceSettings(text)
        this.muteKnown = hasStoredMute(text)
      }
    }
    catch {
      // No file yet.
    }
    this.supervisor = new VoiceSupervisor({
      spawn,
      clock: this.options.clock,
      logger: this.options.logger,
      onMessage: message => this.handle(message),
      onSpawn: () => this.configureChild(),
      onLost: () => this.loseLines(),
      onAvailable: this.options.available,
      onGaveUp: this.options.gaveUp,
    })
    this.supervisor.start()
  }

  stop(): void {
    this.supervisor?.send({ v: 1, type: 'voice.stop' })
    this.supervisor?.stop()
    this.lines.clear()
  }

  /** A meeting may finish its own farewell while she steps aside. */
  interrupt(allowMeeting = false): void {
    if (!this.speaking || (allowMeeting && this.lines.get(this.count)?.aboutMeeting))
      return
    this.command({ v: 1, type: 'voice-stop' })
    // Retire the lines now: a start already in transit must not revive the bubble or mouth.
    this.loseLines()
  }

  /** Whether the applications that Raycast opens are to be watched. It needs the voice to be moved too. */
  get wantsAppWatch(): boolean {
    return this.options.moved.has('app-open') && this.supervisor !== undefined
  }

  setAppWatch(running: boolean): void {
    this.appWatch = running
  }

  /** What the extension really does now. Hammerspoon does the rest. */
  taken(): MovedItem[] {
    if (!this.supervisor?.available)
      return []
    return this.options.moved.has('app-open') && this.appWatch ? ['voice', 'app-open'] : ['voice']
  }

  /** She may not be heard now: muted, listening to you, or a meeting. */
  get silenced(): boolean {
    return this.settings.muted || this.recording || this.meeting || this.seenMeeting
  }

  get inMeeting(): boolean {
    return this.meeting || this.seenMeeting
  }

  /** A line of hers is on its way or is heard. */
  get speaking(): boolean {
    return this.lines.size > 0
  }

  /** A bubble of somebody else: a sound that starts later does not bring the old text back. */
  bubbleChanged(): void {
    this.bubbles += 1
    this.bubbleOf = undefined
  }

  /** It changes with each bubble. */
  get bubbleMark(): number {
    return this.bubbles
  }

  /** It changes with each line of hers. */
  get lineMark(): number {
    return this.count
  }

  /**
   * Says the Japanese of an answer whose bubble is up already. The bubble is not shown again now. When it is
   * still that bubble (`bubbleMark`), it stays until the sound is over. The caller has checked that she may
   * be heard.
   */
  read(text: string, japanese: string, bubbleMark: number, waitMs: number, done: (end: ReadingEnd) => void): void {
    const id = ++this.count
    this.lines.set(id, { sender: 0, text, aboutMeeting: false, done })
    if (bubbleMark === this.bubbles)
      this.bubbleOf = id
    const sent = this.supervisor?.send({ v: 1, type: 'voice.say', id, text, japanese, waitMs })
    if (!sent) {
      this.lines.delete(id)
      done('silent')
    }
  }

  /** Stops the reading of an answer. Another line of hers goes on. */
  stopReading(): void {
    for (const [id, line] of [...this.lines]) {
      if (!line.done)
        continue
      // A newer line stopped this one in the voice process already.
      if (id === this.count)
        this.supervisor?.send({ v: 1, type: 'voice.stop' })
      this.lines.delete(id)
      if (this.bubbleOf === id)
        this.bubbleOf = undefined
      this.endMouth(id)
      line.done('stopped')
    }
  }

  /**
   * Her greeting when you call Raycast. A sound that is not there in a moment is not waited for: there is only
   * the bubble this time. The caller has checked that she may be heard.
   */
  greet(text: string, japanese: string): void {
    this.line(text, japanese, 0, GREETING_TIMES.soundWaitMs)
  }

  /**
   * Shows the line and says it. The caller has checked that she may be heard. With `waitMs`, the sound is
   * dropped when it is not there in that time.
   */
  line(text: string, japanese: string | undefined, sender: number, waitMs?: number, aboutMeeting = false): void {
    const id = ++this.count
    this.options.bubble(text)
    this.lines.set(id, { sender, text, aboutMeeting })
    this.bubbleOf = id
    const sent = this.supervisor?.send({
      v: 1,
      type: 'voice.say',
      id,
      text,
      ...(japanese === undefined ? {} : { japanese }),
      ...(waitMs === undefined ? {} : { waitMs }),
    })
    if (!sent) {
      this.lines.delete(id)
      this.options.publish({ event: 'silent', id: sender })
    }
  }

  /** The line of an application that Raycast opened. The caller has checked that a bubble may be shown. */
  opened(name: string): boolean {
    if (this.options.clock.now() < this.appHoldUntil)
      return false
    const text = openedLine(name).slice(0, LIMITS.textChars)
    if (this.silenced)
      this.options.bubble(text)
    else
      this.line(text, undefined, 0)
    return true
  }

  /**
   * A line that she says by herself. It is aloud only when nothing that the sender knows forbids it.
   * `aboutMeeting`: one of her two lines about a meeting, which may be spoken in it.
   * `through`: a click on the bubble of a line without sound goes through it.
   */
  own(text: string, japanese: string | undefined, voiced: boolean, aboutMeeting = false, through = false): void {
    if (voiced && !this.settings.muted && !this.recording && (aboutMeeting || !this.inMeeting))
      this.line(text, japanese, 0, undefined, aboutMeeting)
    else if (through)
      this.options.bubble(text, undefined, true)
    else
      this.options.bubble(text)
  }

  /** The voice of the settings window. The folder of the local engine stays as Hammerspoon said it. */
  choose(choice: Pick<VoiceSettings, 'engine' | 'vary' | 'timeoutS'>): void {
    if (choice.engine === this.settings.engine && choice.vary === this.settings.vary && choice.timeoutS === this.settings.timeoutS)
      return
    this.command({ v: 1, type: 'voice-config', ...choice, ...(this.settings.sovitsRoot === undefined ? {} : { sovitsRoot: this.settings.sovitsRoot }) })
  }

  /** The "out loud" switch of the settings window. */
  setMuted(muted: boolean): void {
    this.command({ v: 1, type: 'voice-gate', muted, listening: this.listening, meeting: this.meeting })
  }

  get muted(): boolean {
    return this.settings.muted
  }

  /** Whether somebody ever said the switch. Before that, the sender's value is taken over. */
  get mutedKnown(): boolean {
    return this.muteKnown
  }

  command(command: Extract<ControlCommand, { type: 'voice-stop' | 'voice-hold' | 'voice-config' | 'voice-gate' | 'app-open-hold' }>): void {
    switch (command.type) {
      case 'voice-stop':
        this.supervisor?.send({ v: 1, type: 'voice.stop' })
        return
      case 'voice-hold':
        this.supervisor?.send({ v: 1, type: 'voice.hold', durationMs: command.durationMs })
        return
      case 'voice-config': {
        const { v: _v, type: _type, ...config } = command
        this.settings = { muted: this.settings.muted, ...config }
        this.configureChild()
        this.keep()
        return
      }
      case 'voice-gate':
        this.listening = command.listening
        this.meeting = command.meeting
        if (command.muted !== this.settings.muted) {
          this.settings.muted = command.muted
          this.muteKnown = true
          this.keep()
          if (command.muted)
            this.supervisor?.send({ v: 1, type: 'voice.stop' })
        }
        else if (!this.muteKnown) {
          this.muteKnown = true
          this.keep()
        }
        return
      case 'app-open-hold':
        // A voice command started: its receipt is the only line.
        this.appHoldUntil = this.options.clock.now() + 2000
    }
  }

  /** You are recorded now: a talk key, a recording, or the wake word, here or in Hammerspoon. */
  get recording(): boolean {
    return this.listening || this.ownRecording
  }

  ownListening(on: boolean): void {
    this.ownRecording = on
  }

  ownMeeting(on: boolean): void {
    this.seenMeeting = on
  }

  /** Hammerspoon went away: it does not listen and sees no meeting any more. */
  forgetSender(): void {
    this.listening = false
    this.meeting = false
  }

  private configureChild(): void {
    const { muted: _muted, ...config } = this.settings
    this.supervisor?.send({ v: 1, type: 'voice.configure', ...config })
  }

  private keep(): void {
    // A default is not written down: it would look like a choice.
    const { muted, ...config } = this.settings
    void this.options.settings?.write(JSON.stringify(this.muteKnown ? { muted, ...config } : config)).catch(() => {
      this.options.logger.warn(logLine('voice-settings-not-written'))
    })
  }

  private handle(message: VoiceEventMessage): void {
    const line = this.lines.get(message.id)
    if (!line)
      return
    switch (message.type) {
      case 'voice.started':
        this.mouthOf = message.id
        this.options.mouth(message.durationMs)
        // The bubble stays until the sound is over.
        if (this.bubbleOf === message.id) {
          this.options.bubble(line.text, Math.max(2500, Math.min(60_000, message.durationMs + 800)))
          this.bubbleOf = message.id
        }
        // A reading has no sender to tell.
        if (!line.done)
          this.options.publish({ event: 'speaking', id: line.sender, ms: message.durationMs })
        return
      case 'voice.ended':
        this.lines.delete(message.id)
        this.endMouth(message.id)
        if (line.done)
          line.done('spoken')
        else
          this.options.publish({ event: 'spoke', id: line.sender })
        return
      case 'voice.silent':
        this.lines.delete(message.id)
        if (line.done)
          line.done('silent')
        else
          this.options.publish({ event: 'silent', id: line.sender })
    }
  }

  private endMouth(id: number): void {
    if (this.mouthOf !== id)
      return
    this.mouthOf = undefined
    this.options.stopMouth()
  }

  private loseLines(): void {
    const lost = [...this.lines]
    this.lines.clear()
    for (const [id, line] of lost) {
      if (!line.done)
        this.options.publish({ event: this.mouthOf === id ? 'spoke' : 'silent', id: line.sender })
      this.endMouth(id)
      line.done?.('stopped')
    }
  }
}
