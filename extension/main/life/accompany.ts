/**
 * What she does with a song and with osu!. The watchers say what happens (`watch/observers/music.ts` and
 * `osu.ts`); here is what she answers, and when she may.
 *
 * She moves at an easy speed of her own. While a song or osu! goes on, the beat of the sound is asked for
 * (`watch/beats.ts`); when one is clear, her moves keep it, and without it or without the permission they
 * stay at that easy speed.
 *
 * A game is a reason to be quiet for everything else, and this is the one thing that goes on in it: only for
 * osu!, without a voice, and during a play without a bubble, a step, or a jump.
 */
import type { BeatEstimate, MusicEvent, OsuCue, OsuScreen } from '../../shared/desk'
import type { AccompanyAct, ActionName, GrooveMove } from '../../shared/performances'
import type { Clock, TimerHandle } from '../ports'
import type { Performance } from '../triggers'

export const BPM_MIN = 85
export const BPM_MAX = 100
/** One move goes on for this many beats, and then comes a rest. */
export const SEGMENT_MIN_BEATS = 8
export const SEGMENT_MAX_BEATS = 16
export const REST_MIN_BEATS = 2
export const REST_MAX_BEATS = 4
/** A larger thing comes this far apart. */
export const BIG_MIN_MS = 180_000
export const BIG_MAX_MS = 360_000
/** After this long with one song she is as relaxed as she gets. */
export const RELAX_MS = 180_000
/** The soft face of a song is renewed this often. */
export const FACE_RENEW_MS = 7000
/** She looks up first, smiles, and then moves. */
export const SMILE_AT_MS = 1400
export const GROOVE_AT_MS = 2400
export const RESUME_GROOVE_AT_MS = 800
export const NEUTRAL_AFTER_MS = 4000
export const STEP_MS = 500

const MUSIC_LEVEL = 1
const PLAY_LEVEL = 0.3
const STANDING_MOVES: readonly GrooveMove[] = ['nod', 'sway', 'tap', 'shoulder']
const SITTING_MOVES: readonly GrooveMove[] = ['seat', 'sway', 'nod']
const BIG = ['spin', 'hum', 'bliss', 'step'] as const
type Big = typeof BIG[number]

export const PASS_LINES = ['过了！', '漂亮。', '这张拿下了。', '……打得不错嘛。'] as const
export const COMEBACK_LINES = ['终于过了——！', '我就知道你能过。'] as const
export const FAIL_LINE = '啊……'
export const AGAIN_LINE = '再来。'
export const CARE_LINE = '手先歇一下。这张不急。'
const PASS_ACTIONS: readonly ActionName[] = ['hop', 'starryEyes', 'spin']

export interface GrooveState {
  move: GrooveMove | 'none'
  bpm: number
  level: number
  relax: number
}

export interface AccompanyHost {
  clock: Clock
  guard: (name: string, callback: () => void) => () => void
  random: () => number
  /** Quiet, hidden, a recording, a full-screen window, the lock, held, in the air, or on a trip. */
  still: () => boolean
  /** The same for osu!, where the game itself and its full screen do not count. */
  osuStill: () => boolean
  sitting: () => boolean
  /** To which side the middle of the screen is from her: -1 is left. */
  inward: () => -1 | 1
  groove: (state: GrooveState) => void
  /** Asks for the beat of the sound, or no more. */
  listenBeats: (on: boolean) => void
  /** The beat that her moves keep. `undefined`: none. */
  keepBeat: (beat: BeatEstimate | undefined) => void
  /** A play goes on, or ended. */
  playing: (on: boolean) => void
  facing: (degrees: number) => void
  /** One thing of her own, below what you do to her. Nothing when she may not now. */
  perform: (performance: Performance, inGame: boolean) => void
  /** A look toward the pointer. */
  glance: () => void
  /** A line with no voice. */
  bubble: (text: string) => void
  hideBubble: () => void
  /** Sends her to her corner of the Dock. */
  goHome: () => void
}

export interface OsuState {
  screen: OsuScreen
  move: boolean
  cue?: OsuCue
  long?: boolean
}

const NO_GROOVE: GrooveState = { move: 'none', bpm: BPM_MIN, level: 0, relax: 0 }

export class Accompany {
  private music: 'off' | 'playing' | 'paused' = 'off'
  /** When the look and the smile of the start are over, and she moves. */
  private movesAt = 0
  private bpm = BPM_MIN
  private segment: { move: GrooveMove | 'none', until: number } | undefined
  private lastMove: GrooveMove | undefined
  private trackAt = 0
  private bigAt = 0
  private lastBig: Big | undefined
  private faceAt = 0

  private osu: { screen: OsuScreen, move: boolean } = { screen: 'none', move: true }
  private playBpm = BPM_MIN
  private wentHome = false
  private lastPass: ActionName | undefined
  private lastLine: string | undefined
  /** A caring line that came while the next play had begun. */
  private careOwed = false

  private stepTimer: TimerHandle | undefined
  /** The later parts of what she does for one event. */
  private musicSteps: TimerHandle[] = []
  private osuSteps: TimerHandle[] = []

  private sent: GrooveState = NO_GROOVE
  private sentPlaying = false
  private sentFacing = 0
  private beatsOn = true
  private sentBeats = false
  private keeping = false

  constructor(private readonly host: AccompanyHost) {}

  /** A song plays. Her own scenes and her nap stay away then. */
  get listening(): boolean {
    return this.music === 'playing' && !this.host.still()
  }

  /** osu! is in front, and she keeps you company. */
  get company(): boolean {
    return this.osu.screen !== 'none' && !this.host.osuStill()
  }

  /** What the watch process heard. It is dropped when nothing is asked for any more. */
  beat(estimate: BeatEstimate | undefined): void {
    const kept = this.sentBeats ? estimate : undefined
    if (!kept && !this.keeping)
      return
    this.keeping = kept !== undefined
    this.host.keepBeat(kept)
  }

  dispose(): void {
    this.stopSteps()
    this.clear(this.musicSteps)
    this.clear(this.osuSteps)
  }

  /** A song plays or osu! is in front, whether or not she may move now. She does not walk then. */
  get soundOn(): boolean {
    return this.music === 'playing' || this.osu.screen !== 'none'
  }

  /** osu! is in front, whether or not she may move now. */
  get inOsu(): boolean {
    return this.osu.screen !== 'none'
  }

  /** A new page of the stage knows nothing of what was sent. */
  reset(): void {
    this.keeping = false
    this.sent = NO_GROOVE
    this.sentPlaying = false
    this.sentFacing = 0
    this.apply()
  }

  /** Something that may forbid or allow it changed. */
  refresh(): void {
    if (this.host.still())
      this.clear(this.musicSteps)
    if (this.host.osuStill())
      this.clear(this.osuSteps)
    this.apply()
  }

  // ---------------------------------------------------------------------------
  // A song
  // ---------------------------------------------------------------------------

  song(event: MusicEvent): void {
    const now = this.host.clock.now()
    switch (event) {
      case 'start':
        this.newTrack(now)
        this.bigAt = now + this.between(BIG_MIN_MS, BIG_MAX_MS)
        this.begin(true)
        return
      case 'resume':
        this.begin(false)
        return
      case 'change':
        this.newTrack(now)
        if (this.music !== 'playing')
          return this.begin(false)
        // Another way to move, after a small nod to the new one.
        this.segment = undefined
        if (!this.host.still())
          this.host.perform({ face: 'smile', action: 'tiltLeft' }, false)
        this.apply()
        return
      case 'pause':
        if (this.music !== 'playing')
          return
        this.endSong('paused')
        if (this.host.still())
          return
        this.host.perform({ face: 'puzzled', intensity: 0.5, plain: true, action: 'tiltRight' }, false)
        this.host.glance()
        this.later(this.musicSteps, NEUTRAL_AFTER_MS, () => this.host.perform({ face: 'relieved', intensity: 0.4, holdMs: 1200, plain: true }, false))
        return
      case 'stop':
        this.endSong('off')
    }
  }

  private newTrack(now: number): void {
    this.trackAt = now
    this.bpm = Math.round(this.between(BPM_MIN, BPM_MAX))
  }

  /** `full`: a song begins, and not one that goes on after a pause. */
  private begin(full: boolean): void {
    this.clear(this.musicSteps)
    this.music = 'playing'
    this.movesAt = this.host.clock.now() + (full ? GROOVE_AT_MS : RESUME_GROOVE_AT_MS)
    this.segment = undefined
    if (!this.host.still() && full) {
      this.host.perform({ face: 'expectant', holdMs: SMILE_AT_MS, plain: true, action: 'lookUp' }, false)
      this.later(this.musicSteps, SMILE_AT_MS, () => this.host.perform({ face: 'bliss', holdMs: 2500 }, false))
    }
    else if (!this.host.still()) {
      this.host.perform({ face: 'smile', holdMs: 2500 }, false)
    }
    this.later(this.musicSteps, this.movesAt - this.host.clock.now(), () => this.apply())
    this.step()
    // The beat is asked for at once, so that it is known when she starts to move.
    this.apply()
  }

  private endSong(state: 'off' | 'paused'): void {
    this.music = state
    this.segment = undefined
    this.clear(this.musicSteps)
    this.stopSteps()
    this.apply()
  }

  /** While a song plays: the next move, the soft face, and now and then a larger thing. */
  private step(): void {
    this.stopSteps()
    this.stepTimer = this.host.clock.setTimeout(this.host.guard('accompany-step', () => {
      this.stepTimer = undefined
      if (this.music !== 'playing')
        return
      this.step()
      const now = this.host.clock.now()
      if (now >= this.movesAt && this.osu.screen === 'none' && !this.host.still()) {
        if (now >= this.bigAt)
          this.big()
        else if (now >= this.faceAt) {
          this.faceAt = now + FACE_RENEW_MS
          this.host.perform({ face: 'smile', intensity: 0.6, holdMs: FACE_RENEW_MS + 1000, plain: true }, false)
        }
      }
      this.apply()
    }), STEP_MS)
  }

  private stopSteps(): void {
    if (this.stepTimer !== undefined)
      this.host.clock.clearTimeout(this.stepTimer)
    this.stepTimer = undefined
  }

  /** The move of now: each for 8 to 16 beats, never the same twice in a row, with a rest between. */
  private current(): GrooveState {
    const now = this.host.clock.now()
    if (!this.segment || now >= this.segment.until) {
      const beat = 60_000 / this.bpm
      if (this.segment && this.segment.move !== 'none') {
        this.segment = { move: 'none', until: now + beat * Math.round(this.between(REST_MIN_BEATS, REST_MAX_BEATS)) }
      }
      else {
        const moves = (this.host.sitting() ? SITTING_MOVES : STANDING_MOVES).filter(move => move !== this.lastMove)
        const move = this.one(moves)
        this.lastMove = move
        this.segment = { move, until: now + beat * Math.round(this.between(SEGMENT_MIN_BEATS, SEGMENT_MAX_BEATS)) }
      }
    }
    // In steps of a tenth, so that a new message is not needed all the time.
    const relax = Math.floor(Math.min(1, (now - this.trackAt) / RELAX_MS) * 10) / 10
    const { move } = this.segment
    return move === 'none' ? NO_GROOVE : { move, bpm: this.bpm, level: MUSIC_LEVEL, relax }
  }

  private big(): void {
    this.bigAt = this.host.clock.now() + this.between(BIG_MIN_MS, BIG_MAX_MS)
    // On her seat she does not turn and does not step.
    const pool = BIG.filter(item => item !== this.lastBig && !(this.host.sitting() && (item === 'spin' || item === 'step')))
    const big = this.one(pool)
    this.lastBig = big
    // The soft face waits until the large one is over.
    this.faceAt = this.host.clock.now() + FACE_RENEW_MS
    const performances: Readonly<Record<Big, Performance>> = {
      spin: { face: 'smile', action: 'spin' },
      hum: { face: 'bliss', holdMs: 5000, plain: true, mark: 'note', action: 'sway' },
      bliss: { face: 'bliss', holdMs: 6000 },
      step: { face: 'smile', action: 'stepDance' },
    }
    this.host.perform(performances[big], false)
  }

  // ---------------------------------------------------------------------------
  // osu!
  // ---------------------------------------------------------------------------

  game(state: OsuState): void {
    const before = this.osu.screen
    this.osu = { screen: state.screen, move: state.move }
    if (state.screen !== before) {
      this.clear(this.osuSteps)
      if (state.screen === 'play') {
        this.playBpm = Math.round(this.between(BPM_MIN, BPM_MAX))
        if (!this.host.osuStill() && state.move) {
          this.host.hideBubble()
          if (!this.wentHome && !this.host.sitting()) {
            this.wentHome = true
            this.host.goHome()
          }
        }
      }
      if (state.screen === 'none') {
        this.wentHome = false
        this.careOwed = false
      }
    }
    this.apply()
    // During a play nothing is added, also for the one before it: a quick retry has already begun.
    if (state.screen === 'play') {
      this.careOwed ||= state.cue === 'failCare'
      return
    }
    if (state.screen === 'none' || this.host.osuStill())
      return
    const cue = state.cue ?? (this.careOwed ? 'failCare' : undefined)
    this.careOwed = false
    if (cue !== undefined)
      this.cue(cue, state.long === true)
  }

  private cue(cue: OsuCue, long: boolean): void {
    this.clear(this.osuSteps)
    const perform = (performance: Performance): void => {
      if (!this.host.osuStill())
        this.host.perform(performance, true)
    }
    const say = (text: string): void => {
      if (!this.host.osuStill() && this.osu.screen !== 'play')
        this.host.bubble(text)
    }
    switch (cue) {
      case 'pass': {
        const action = this.one(PASS_ACTIONS.filter(item => item !== this.lastPass))
        this.lastPass = action
        perform({ face: 'expectant', action })
        say(this.line(PASS_LINES))
        // A long map: she stays glad a while longer.
        if (long)
          this.later(this.osuSteps, 2800, () => perform({ face: 'bliss', holdMs: 4000, action: 'hopTwice' }))
        return
      }
      case 'comeback':
        perform({ face: 'surprised', action: 'spin' })
        say(this.line(COMEBACK_LINES))
        this.later(this.osuSteps, 2500, () => perform({ face: 'expectant', action: 'hopTwice' }))
        this.later(this.osuSteps, 4800, () => perform({ face: 'bliss', holdMs: long ? 6000 : 4000, action: 'starryEyes' }))
        return
      case 'fail':
        perform({ face: 'startled', holdMs: 1200, action: 'flinch' })
        say(FAIL_LINE)
        this.later(this.osuSteps, 1300, () => {
          perform({ face: 'serious', holdMs: 3000, action: 'puffChest' })
          say(AGAIN_LINE)
        })
        return
      case 'failQuiet':
        perform({ face: 'relieved', intensity: 0.5, holdMs: 3000, plain: true })
        return
      case 'failCare':
        perform({ face: 'worried', holdMs: 4000, action: 'leanIn' })
        say(CARE_LINE)
        return
      case 'peek':
        perform({ action: 'peek' })
        return
      case 'wait':
        perform({ face: 'puzzled', holdMs: 4000, action: 'tiltLeft' })
    }
  }

  private line(lines: readonly string[]): string {
    const text = this.one(lines.filter(item => item !== this.lastLine))
    this.lastLine = text
    return text
  }

  // ---------------------------------------------------------------------------
  // A look at one of them by its name
  // ---------------------------------------------------------------------------

  demo(act: AccompanyAct): void {
    switch (act) {
      case 'music.start':
        return this.song('start')
      case 'music.change':
        return this.song('change')
      case 'music.pause':
        return this.song('pause')
      case 'music.big':
        if (!this.host.still())
          this.big()
        return
      case 'music.stop':
        return this.song('stop')
      case 'beats.on':
      case 'beats.off':
        this.beatsOn = act === 'beats.on'
        return this.apply()
      case 'osu.select':
        return this.game({ screen: 'select', move: true })
      case 'osu.play':
        return this.game({ screen: 'play', move: true })
      case 'osu.stop':
        return this.game({ screen: 'none', move: true })
      default:
        this.game({
          screen: 'results',
          move: true,
          cue: act === 'osu.passLong' ? 'pass' : act.slice('osu.'.length) as OsuCue,
          ...(act === 'osu.passLong' ? { long: true } : {}),
        })
    }
  }

  // ---------------------------------------------------------------------------

  /** Sends what differs from what was sent last. */
  private apply(): void {
    const play = this.osu.screen === 'play'
    const joins = play && this.osu.move && !this.host.osuStill()
    // The sound is listened to only while osu! is in front or a song plays, and only while she may move to it.
    const listen = this.beatsOn && (this.osu.screen === 'none'
      ? this.music === 'playing' && !this.host.still()
      : this.osu.move && !this.host.osuStill())
    if (listen !== this.sentBeats) {
      this.sentBeats = listen
      this.host.listenBeats(listen)
      if (!listen)
        this.beat(undefined)
    }
    let groove = NO_GROOVE
    if (joins)
      groove = { move: 'nod', bpm: this.playBpm, level: PLAY_LEVEL, relax: 0 }
    else if (this.osu.screen === 'none' && this.music === 'playing' && this.host.clock.now() >= this.movesAt && !this.host.still())
      groove = this.current()
    // After a break she starts with a new move, and not with the rest of the old one.
    else
      this.segment = undefined
    if (play !== this.sentPlaying) {
      this.sentPlaying = play
      this.host.playing(play)
    }
    const facing = joins ? 45 * this.host.inward() : 0
    if (facing !== this.sentFacing) {
      this.sentFacing = facing
      this.host.facing(facing)
    }
    const { move, bpm, level, relax } = this.sent
    if (groove.move === move && (groove.move === 'none' || (groove.bpm === bpm && groove.level === level && groove.relax === relax)))
      return
    this.sent = groove
    this.host.groove(groove)
  }

  private between(min: number, max: number): number {
    return min + this.host.random() * (max - min)
  }

  private one<T>(list: readonly T[]): T {
    return list[Math.min(list.length - 1, Math.floor(this.host.random() * list.length))]!
  }

  private later(list: TimerHandle[], ms: number, run: () => void): void {
    list.push(this.host.clock.setTimeout(this.host.guard('accompany-later', run), ms))
  }

  private clear(list: TimerHandle[]): void {
    for (const timer of list.splice(0))
      this.host.clock.clearTimeout(timer)
  }
}
