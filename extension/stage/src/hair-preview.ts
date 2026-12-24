/**
 * The poses of the offline preview that show the hair: the head tilted, down, or shaken, the body bent, and the
 * wind of a throw from the side or of a fall.
 * Only the preview page sends them, with `HAIR_PREVIEW_EVENT` on the window of the stage. Each one stays until the
 * next one, so that it can be photographed.
 */

/** The event of the window of the stage. Its `detail` is a `HairPreviewName`. */
export const HAIR_PREVIEW_EVENT = 'natsume:hair-preview'

export const HAIR_PREVIEW_NAMES = ['left', 'right', 'down', 'shake', 'bow', 'gust', 'fall', 'off'] as const

export type HairPreviewName = (typeof HAIR_PREVIEW_NAMES)[number]

export interface HairPreviewPose {
  /** Values of the parameters of the head, in the units of the model. */
  angleX: number
  angleY: number
  angleZ: number
  /** The bend of the figure, in degrees. */
  bend: number
  /** The speed of a throw across the screen, in points per second. */
  wind: number
  /** The float of a fall, from 0 to 1. */
  lift: number
}

const UPRIGHT: Readonly<HairPreviewPose> = Object.freeze({ angleX: 0, angleY: 0, angleZ: 0, bend: 0, wind: 0, lift: 0 })
/** The head shakes this long, and then stays in the middle while the hair settles. */
export const SHAKE_MS = 1500
const SHAKE_HZ = 2

export function isHairPreviewName(value: unknown): value is HairPreviewName {
  return (HAIR_PREVIEW_NAMES as readonly unknown[]).includes(value)
}

/** The fastest flight across the screen (see the body process). */
const GUST = 3500

/** The pose of a name, this long after it was asked for. `off` gives none, and the stage goes on as before. */
export function hairPreviewPose(name: HairPreviewName, sinceMs: number): HairPreviewPose | undefined {
  switch (name) {
    case 'left':
      return { ...UPRIGHT, angleZ: -30 }
    case 'right':
      return { ...UPRIGHT, angleZ: 30 }
    case 'down':
      return { ...UPRIGHT, angleY: -20 }
    case 'shake':
      return { ...UPRIGHT, angleX: sinceMs < SHAKE_MS ? 30 * Math.sin(2 * Math.PI * SHAKE_HZ * sinceMs / 1000) : 0 }
    case 'bow':
      return { ...UPRIGHT, bend: 20 }
    case 'gust':
      return { ...UPRIGHT, wind: GUST }
    case 'fall':
      return { ...UPRIGHT, lift: 1 }
    case 'off':
      return undefined
  }
}
