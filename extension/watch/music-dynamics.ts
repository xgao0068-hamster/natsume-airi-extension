import type { MusicEnergy } from '../shared/desk'
import type { Tracked } from './beat-tracker'

/**
 * Classify short sections, independently of the tempo search. Count attacks only once
 * across adjacent FFT frames. The marks already compensate for playback
 * volume. Only near silence needs an absolute level.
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
  private previous: number | undefined

  reset(): void {
    this.previous = undefined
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
    // Count a hit per second as roughly 0.02 of the normalized low-band rise.
    // Average adjacent windows so a fill or a gain jump cannot dominate a bar.
    const score = loud < 0.001 ? 0 : kick + 0.02 * density
    const drive = (score + (this.previous ?? score)) / 2
    this.previous = score
    const quiet = drive < (this.energy === 'quiet' ? 0.14 : 0.13)
    const lively = drive >= (this.energy === 'lively' ? 0.20 : 0.22)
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
