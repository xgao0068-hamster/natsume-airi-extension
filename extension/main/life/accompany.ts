/**
 * What she does with a song and with osu!. The watchers say what happens (`watch/observers/music.ts` and
 * `osu.ts`); here is what she answers, and when she may.
 *
 * While a song or osu! goes on, the beat of the sound is asked for (`watch/beats.ts`). While one is clear, she
 * moves on it (`stage/src/groove.ts`). Without it, and without the permission for it, nothing that she does has
 * a beat: she listens quietly, and now and then tilts her head or smiles, at no even pace.
 *
 * A game is a reason to be quiet for everything else, and this is the one thing that goes on in it: only for
 * osu!, without a voice, and during a play without a bubble, a step, or a jump.
 */
import type { BeatMode } from '../../settings/beat-status'
import type { BeatEstimate, MusicEnergy, MusicEvent, OsuCue, OsuScreen } from '../../shared/desk'
import type { AccompanyAct, ActionName, GrooveMove } from '../../shared/performances'
import type { Clock, TimerHandle } from '../ports'
import type { Performance } from '../triggers'

import { ACTION_MS } from '../../shared/performances'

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
/** With no beat, a slow tilt of her head or a smile comes this far apart, at random. */
export const QUIET_MIN_MS = 7000
export const QUIET_MAX_MS = 16_000

const CHORUS = ['hopTwice', 'cheer', 'stepDance'] as const
const BIG_GAP_MS = 45_000
const LIVELY_MS = 90_000
const LIVELY_MOVES: readonly GrooveMove[] = ['step', 'nod', 'shoulder']
const LIVELY_SEATED: readonly GrooveMove[] = ['nod', 'shoulder']
const PLAY_LEVEL = 0.3
const STANDING_MOVES: readonly GrooveMove[] = ['nod', 'sway', 'tap', 'shoulder']
const SITTING_MOVES: readonly GrooveMove[] = ['seat', 'sway', 'nod']
const BIG = ['spin', 'hum', 'bliss'] as const
type Big = typeof BIG[number]

export const PASS_LINES = ['过了！', '漂亮。', '这张拿下了。', '……打得不错嘛。'] as const
export const COMEBACK_LINES = ['终于过了——！', '我就知道你能过。'] as const
export const FAIL_LINE = '啊……'
export const AGAIN_LINE = '再来。'
export const CARE_LINE = '手先歇一下。这张不急。'
const PASS_ACTIONS: readonly ActionName[] = ['cheer', 'hop', 'starryEyes', 'spin']

export interface GrooveState {
  energy?: MusicEnergy
  move: GrooveMove | 'none'
  level: number
  relax: number
}

export interface AccompanyHost {
  clock: Clock
  guard: (name: string, callback: () => void) => () => void
  random: () => number
  /** Quiet, hidden, a recording, the lock, held, in the air, or on a trip. A full screen does not count. */
  still: () => boolean
  /** The same for osu!, where the game itself does not count. */
  osuStill: () => boolean
  sitting: () => boolean
  /** To which side the middle of the screen is from her: -1 is left. */
  inward: () => -1 | 1
  groove: (state: GrooveState) => void
  beatModeChanged?: () => void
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

const NO_GROOVE: GrooveState = { move: 'none', level: 0, relax: 0 }

export class Accompany {
  private music: 'off' | 'playing' | 'paused' = 'off'
  /** When the look and the smile of the start are over, and she moves. */
  private movesAt = 0
  /** When she next does one of the quiet things of a song with no beat. */
  private quietAt = 0
  private tilt: 'tiltLeft' | 'tiltRight' = 'tiltRight'
  /** When the tilt for a new track was last asked for, while it may still run. */
  private trackTiltAt = -Infinity
  private segment: { move: GrooveMove | 'none', until: number } | undefined
  private lastMove: GrooveMove | undefined
  private trackAt = 0
  private bigAt = 0
  private lastBig: Big | undefined
  private lastChorus: typeof CHORUS[number] | undefined
  private lastBigAt = -Infinity
  private energy: MusicEnergy | undefined
  private pendingEnergy: { energy: MusicEnergy, timer: TimerHandle } | undefined
  private easeAt = Infinity
  private seated = false
  private faceAt = 0

  private osu: { screen: OsuScreen, move: boolean } = { screen: 'none', move: true }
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
  private beatsAllowed = true
  private beatsOn = true
  private readonly beatSteps: TimerHandle[] = []

  private sentBeats = false
  private mode: BeatMode = 'waiting'

  get beatMode(): BeatMode {
    return this.mode
  }
  /** The beat that her moves keep, and when it was heard. */
  private kept: { estimate: BeatEstimate, at: number } | undefined

  constructor(private readonly host: AccompanyHost) {}

  /** She has the beat and moves to it. The short rests between two of her moves are part of it. */
  get following(): boolean {
    if (!this.kept)
      return false
    if (this.osu.screen === 'none')
      return this.music === 'playing' && !this.host.still() && this.host.clock.now() >= this.movesAt
    return this.osu.screen === 'play' && this.osu.move && !this.host.osuStill()
  }

  /** A demo can pause the beat, but cannot override the saved opt-out. */
  allowBeats(allowed: boolean): void {
    if (allowed === this.beatsAllowed)
      return
    this.beatsAllowed = allowed
    this.apply()
  }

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
    const next = this.sentBeats ? estimate : undefined
    if (!next && !this.kept)
      return
    const changed = (next === undefined) !== (this.kept === undefined)
    this.kept = next && { estimate: next, at: this.host.clock.now() }
    this.host.keepBeat(next)
    if (!next)
      this.clearEnergy()
    else if (next.energy)
      this.followEnergy(next.energy, next.in, changed)
    if (!changed)
      return
    // The quiet things start anew after a beat, and do not follow close on it.
    if (!next)
      this.quietAt = this.host.clock.now() + this.between(QUIET_MIN_MS, QUIET_MAX_MS)
    this.apply()
  }

  private followEnergy(energy: MusicEnergy, delay: number, acquired: boolean): void {
    // Keep the announced landing. A slow output device can place it several
    // reports ahead, so re-arming on each report would postpone it forever.
    if (this.pendingEnergy?.energy === energy)
      return
    this.cancelChange()
    if (this.energy === energy)
      return
    if (acquired || (this.energy === undefined && energy === 'normal')) {
      // The first move already enters on a strong beat. No chorus on acquisition.
      this.energy = energy
      this.easeAt = energy === 'lively' ? this.host.clock.now() + LIVELY_MS : Infinity
      return
    }
    const timer = this.host.clock.setTimeout(this.host.guard('music-energy', () => {
      this.pendingEnergy = undefined
      if (this.kept?.estimate.energy !== energy)
        return
      const now = this.host.clock.now()
      const rising = this.energy !== undefined && energy === 'lively'
      this.energy = energy
      this.easeAt = energy === 'lively' ? now + LIVELY_MS : Infinity
      this.segment = undefined
      if (rising && this.listening && !this.inOsu && now >= this.movesAt)
        this.highlight()
      this.apply()
    }), Math.max(0, delay))
    this.pendingEnergy = { energy, timer }
  }

  private cancelChange(): void {
    if (this.pendingEnergy)
      this.host.clock.clearTimeout(this.pendingEnergy.timer)
    this.pendingEnergy = undefined
  }

  private clearEnergy(): void {
    this.clear(this.beatSteps)
    this.cancelChange()
    this.energy = undefined
    this.easeAt = Infinity
    this.segment = undefined
  }

  dispose(): void {
    this.clearEnergy()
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
    this.clearEnergy()
    this.kept = undefined
    this.sent = NO_GROOVE
    this.sentPlaying = false
    this.sentFacing = 0
    this.trackTiltAt = -Infinity
    this.apply()
  }

  /** Something that may forbid or allow it changed. */
  refresh(): void {
    if (this.host.still()) {
      this.clear(this.musicSteps)
      this.trackTiltAt = -Infinity
    }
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
          this.greetTrack(now)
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

  /**
   * One song may be told twice in a moment, as two tracks. A tilt that still runs is left to end, and not
   * started over. A skipped one does not make the wait longer, and a clock that went back does not hold.
   */
  private greetTrack(now: number): void {
    const since = now - this.trackTiltAt
    if (since >= 0 && since < ACTION_MS.tiltLeft) {
      this.host.perform({ face: 'smile' }, false)
      return
    }
    this.trackTiltAt = now
    this.host.perform({ face: 'smile', action: 'tiltLeft' }, false)
  }

  private newTrack(now: number): void {
    this.clearEnergy()
    this.trackAt = now
  }

  /** `full`: a song begins, and not one that goes on after a pause. */
  private begin(full: boolean): void {
    this.clear(this.musicSteps)
    // A start or a resume has moves of its own, and what ran before it does not count.
    this.trackTiltAt = -Infinity
    this.music = 'playing'
    this.movesAt = this.host.clock.now() + (full ? GROOVE_AT_MS : RESUME_GROOVE_AT_MS)
    this.segment = undefined
    this.quietAt = this.movesAt + this.between(QUIET_MIN_MS, QUIET_MAX_MS)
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

  /** While a song plays: the next move, the soft face, and now and then a larger thing or a quiet one. */
  private step(): void {
    this.stopSteps()
    this.stepTimer = this.host.clock.setTimeout(this.host.guard('accompany-step', () => {
      this.stepTimer = undefined
      if (this.music !== 'playing')
        return
      this.step()
      const now = this.host.clock.now()
      if (now >= this.movesAt && this.osu.screen === 'none' && !this.host.still()) {
        if (now >= this.bigAt && now - this.lastBigAt >= BIG_GAP_MS) {
          this.big()
        }
        else if (!this.kept && now >= this.quietAt) {
          this.quiet()
        }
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

  /** The stage times the entrance and exit of each move to the strong beats. */
  private current(): GrooveState {
    const now = this.host.clock.now()
    if (!this.kept) {
      this.segment = undefined
      return NO_GROOVE
    }
    const beat = this.kept.estimate.period
    const seated = this.host.sitting()
    const quiet = this.energy === 'quiet'
    const lively = this.energy === 'lively'
    if (this.seated !== seated) {
      this.seated = seated
      this.segment = undefined
    }
    if (now >= this.easeAt) {
      this.segment = { move: 'none', until: now + 8 * beat }
      this.easeAt = this.segment.until + LIVELY_MS
    }
    if (!this.segment || now >= this.segment.until) {
      if (this.segment && this.segment.move !== 'none') {
        const rest = quiet ? this.between(6, 10) : lively ? 1 : this.between(REST_MIN_BEATS, REST_MAX_BEATS)
        this.segment = { move: 'none', until: now + beat * Math.round(rest) }
      }
      else {
        const pool = lively ? (seated ? LIVELY_SEATED : LIVELY_MOVES) : (seated ? SITTING_MOVES : STANDING_MOVES)
        const move = quiet ? (seated ? 'seat' : 'sway') : this.one(pool.filter(move => move !== this.lastMove))
        const length = quiet ? 8 : this.between(SEGMENT_MIN_BEATS, SEGMENT_MAX_BEATS)
        this.lastMove = move
        this.segment = { move, until: now + beat * Math.round(length) }
      }
    }
    // In steps of a tenth, so that a new message is not needed all the time.
    const relax = Math.floor(Math.min(1, (now - this.trackAt) / RELAX_MS) * 10) / 10
    const { move } = this.segment
    // Rest the body between moves without lowering the arms between them.
    if (move === 'none')
      return lively ? { ...NO_GROOVE, energy: 'lively' } : NO_GROOVE
    return { move, level: 1, relax, energy: this.energy ?? 'normal' }
  }

  /** She listens: her head to one side and then to the other, or a smile, with no pace of its own. */
  private quiet(): void {
    const now = this.host.clock.now()
    this.quietAt = now + this.between(QUIET_MIN_MS, QUIET_MAX_MS)
    this.faceAt = now + FACE_RENEW_MS
    if (this.host.random() < 0.3) {
      this.host.perform({ face: 'bliss', holdMs: 4000, plain: true }, false)
      return
    }
    this.tilt = this.tilt === 'tiltLeft' ? 'tiltRight' : 'tiltLeft'
    this.host.perform({ face: 'smile', intensity: 0.6, holdMs: FACE_RENEW_MS, plain: true, action: this.tilt }, false)
  }

  /**
   * A larger thing. Those that move her turn only when there is a beat, and begin on a strong one. She does
   * none that has a pace of its own, which would cross the beat of the song.
   */
  private big(): void {
    this.bigAt = this.host.clock.now() + this.between(BIG_MIN_MS, BIG_MAX_MS)
    // On her seat she does not turn, and with no beat neither.
    const pool = BIG.filter(item => item !== this.lastBig && !(item === 'spin' && (this.host.sitting() || !this.kept)))
    const big = this.one(pool)
    this.lastBig = big
    // The soft face waits until the large one is over.
    this.faceAt = this.host.clock.now() + FACE_RENEW_MS
    const performances: Readonly<Record<Big, Performance>> = {
      spin: { face: 'smile', action: 'spin' },
      hum: { face: 'bliss', holdMs: 5000, plain: true, mark: 'note' },
      bliss: { face: 'bliss', holdMs: 6000 },
    }
    const run = (): void => {
      if (this.host.still() || this.inOsu || this.host.clock.now() - this.lastBigAt < BIG_GAP_MS)
        return
      if (big === 'spin' && (!this.kept || this.host.sitting()))
        return
      this.lastBigAt = this.host.clock.now()
      this.host.perform(performances[big], false)
    }
    if (!this.kept) {
      run()
      return
    }
    const round = this.kept.estimate.period * 2
    const toStrong = this.kept.estimate.in - (this.host.clock.now() - this.kept.at)
    this.later(this.beatSteps, ((toStrong % round) + round) % round, run)
  }

  /** Already on a strong beat. Leave the independent three-to-six-minute timer alone. */
  private highlight(): void {
    const now = this.host.clock.now()
    if (now - this.lastBigAt < BIG_GAP_MS)
      return
    this.lastBigAt = now
    this.faceAt = now + FACE_RENEW_MS
    if (this.host.sitting())
      this.host.perform({ face: 'bliss', holdMs: 5000, plain: true, mark: 'note' }, false)
    else {
      this.lastChorus = this.one(CHORUS.filter(action => action !== this.lastChorus))
      this.host.perform({ face: 'smile', action: this.lastChorus }, false)
    }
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
        // A cheer for a pass, and another way the time after it.
        const action = this.lastPass === 'cheer' ? this.one(PASS_ACTIONS.filter(item => item !== 'cheer')) : 'cheer'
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
        this.later(this.osuSteps, 2500, () => perform({ face: 'expectant', action: 'cheer' }))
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
    const enabled = this.beatsAllowed && this.beatsOn
    const listen = enabled && (this.osu.screen === 'none'
      ? this.music === 'playing' && !this.host.still()
      : this.osu.move && !this.host.osuStill())
    const mode = !enabled ? 'off' : listen ? 'wanted'
      : this.music === 'playing' || this.osu.screen !== 'none' ? 'paused' : 'waiting'
    if (mode !== this.mode) {
      this.mode = mode
      this.host.beatModeChanged?.()
    }
    if (listen !== this.sentBeats) {
      this.sentBeats = listen
      this.host.listenBeats(listen)
      // Not by `beat`, which would come back here.
      if (!listen && this.kept) {
        this.clearEnergy()
        this.kept = undefined
        this.quietAt = this.host.clock.now() + this.between(QUIET_MIN_MS, QUIET_MAX_MS)
        this.host.keepBeat(undefined)
      }
    }
    let groove = NO_GROOVE
    if (joins && enabled)
      groove = { move: 'nod', level: this.energy === 'quiet' ? 0.22 : this.energy === 'normal' ? 0.26 : PLAY_LEVEL, relax: 0 }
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
    const { move, level, relax } = this.sent
    if (groove.energy === this.sent.energy && groove.move === move && (groove.move === 'none' || (groove.level === level && groove.relax === relax)))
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
