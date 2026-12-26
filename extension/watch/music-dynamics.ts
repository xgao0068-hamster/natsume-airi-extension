import type { MusicEnergy } from '../shared/desk'
import type { Tracked } from './beat-tracker'

/**
 * Classify short sections, independently of the tempo search. Count attacks only once
 * across adjacent FFT frames. The marks are gain-normalized, so keep the absolute
 * loudness too: even the loudest part of a soft song can still be soft.
 */
export class MusicDynamics {
  energy: MusicEnergy | undefined
  private candidate: MusicEnergy | undefined
  private steadyMs = 0
  private period = 0
  private elapsed = 0
  private loud = 0
  private kick = 0
  private hits = 0
  private gap = 0

  reset(): void {
    this.energy = this.candidate = undefined
    this.period = this.steadyMs = this.gap = 0
    this.clearWindow()
  }

  private clearWindow(): void {
    this.elapsed = this.loud = this.kick = this.hits = 0
  }

  push(hop: number, full: readonly number[], marks: readonly number[][], beat: Tracked | 'none' | undefined): void {
    if (beat === 'none' && this.period) {
      this.reset()
      return
    }
    if (beat && beat !== 'none') {
      this.period = beat.period
      // Pick the initial move from the evidence gathered while acquiring the beat.
      this.energy ??= this.candidate
    }
    for (let i = 0; i < full.length; i++) {
      const m = marks[i]!
      this.elapsed += hop
      this.loud += full[i]! * hop
      this.kick += m[0]! * hop
      this.gap += hop
      // Bass attacks and brighter drum hits, including subdivisions.
      if (this.gap >= 110 && m[0]! + m[1]! + m[2]! + m[3]! > 0.65) {
        this.hits++
        this.gap = 0
      }
      if (this.elapsed >= 2000) {
        this.consider()
        this.clearWindow()
      }
    }
  }

  private consider(): void {
    const loud = this.loud / this.elapsed
    const kick = this.kick / this.elapsed
    const density = this.hits * 1000 / this.elapsed
    // Require percussion as well as volume. Use different thresholds on the way
    // down so that a few extra hits near the boundary do not alternate the moves.
    const soft = this.energy === 'quiet'
    const high = this.energy === 'lively'
    const quiet = loud < (soft ? 0.06 : 0.04) || (density < (soft ? 1.6 : 1.3) && kick < 0.085)
    const lively = loud >= (high ? 0.085 : 0.115)
      && kick + 0.035 * density >= (high ? 0.18 : 0.22)
    const next = quiet ? 'quiet' : lively ? 'lively' : 'normal'
    if (this.candidate !== next) {
      this.candidate = next
      this.steadyMs = 0
    }
    this.steadyMs += this.elapsed
    // At least two four-beat bars of actual audio, excluding speech and gaps.
    if (this.period && this.steadyMs >= 8 * this.period)
      this.energy = next
  }
}
