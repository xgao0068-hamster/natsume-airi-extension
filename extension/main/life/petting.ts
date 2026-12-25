/**
 * What she does when you touch her: by the part, and by how long you have gone on. She is shy at first, then
 * she enjoys it, and then it gets embarrassing.
 */

import type { FaceName } from '../../shared'
import type { Performance } from '../triggers'

import { withDrawnPetting, withoutRepeat } from '../drawn-face-triggers'

export type PetPart = 'head' | 'face' | 'body' | 'skirt' | 'feet'

/** A touch within this time of the one before goes on the same row. */
export const PET_GAP_MS = 6000
/** The first touch of a row that she enjoys, and the first that embarrasses her. */
export const ENJOY_FROM = 3
export const EMBARRASSED_FROM = 5

export type Stages = readonly [shy: readonly Performance[], enjoy: readonly Performance[], embarrassed: readonly Performance[]]

const ROWS: Record<PetPart, Stages> = {
  head: [
    [{ face: 'shy' }, { face: 'shy', action: 'tiltRight' }, { face: 'smile' }],
    [{ face: 'smile', action: 'tiltLeft' }, { face: 'bliss', action: 'sway' }, { action: 'giggle' }, { face: 'smile' }],
    [{ face: 'awkward', action: 'lookDown' }, { face: 'shy', action: 'recoil' }, { face: 'pout', action: 'hips' }],
  ],
  face: [
    [{ face: 'surprised', action: 'blinkDouble' }, { face: 'shy', action: 'tiltLeft' }],
    [{ face: 'bliss' }, { face: 'smile', action: 'tiltRight' }, { face: 'smile' }],
    [{ face: 'pout', action: 'shake' }, { face: 'awkward', action: 'recoil' }],
  ],
  body: [
    [{ face: 'smile', action: 'leanIn' }, { face: 'puzzled', action: 'tiltLeft' }, { face: 'smile' }],
    [{ face: 'smile', action: 'sway' }, { face: 'bliss', action: 'nod' }, { face: 'smile' }],
    [{ face: 'awkward', action: 'recoil' }, { face: 'shy', action: 'lookDown' }, { face: 'puffed', action: 'hips' }],
  ],
  skirt: [
    [{ face: 'startled', action: 'flinch' }, { face: 'puzzled', action: 'lookDown' }],
    [{ face: 'puffed', action: 'shake' }, { face: 'pout', action: 'recoil' }],
    [{ face: 'shy', action: 'recoil' }, { face: 'aggrieved', action: 'lookDown' }],
  ],
  feet: [
    [{ face: 'surprised', action: 'tiptoe' }, { face: 'puzzled', action: 'lookDown' }],
    [{ face: 'smile', action: 'tiptoe' }, { face: 'mischief', action: 'sway' }],
    [{ face: 'awkward', action: 'recoil' }, { face: 'shy', action: 'tiptoe' }],
  ],
}

export const PETTING = withDrawnPetting(ROWS)

export class Petting {
  private row = 0
  private at = Number.NEGATIVE_INFINITY
  private readonly last = new Map<PetPart, Performance>()

  /**
   * The next reaction of a part. It is never the one of the time before on the same part, and not the drawn
   * face that she showed last.
   */
  next(part: PetPart, now: number, random: () => number, lastFace?: FaceName): Performance {
    this.row = now - this.at <= PET_GAP_MS ? this.row + 1 : 1
    this.at = now
    const stage = this.row >= EMBARRASSED_FROM ? 2 : this.row >= ENJOY_FROM ? 1 : 0
    const others = PETTING[part][stage].filter(item => item !== this.last.get(part))
    const pool = withoutRepeat(others, item => item.face, lastFace)
    const pick = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]!
    this.last.set(part, pick)
    return pick
  }

  /** A rub that goes on keeps the row. */
  touch(now: number): void {
    this.at = now
  }
}
