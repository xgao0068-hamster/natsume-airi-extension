/**
 * The offline preview turns one part of the look off and on with this event on the window of the stage, so
 * that the two can be recorded next to each other. Nothing else sends it.
 */
export const TEXTURE_EVENT = 'natsume:texture'

export const TEXTURE_PARTS = Object.freeze(['shadow', 'face', 'rhythm', 'breath', 'skirt', 'light', 'speed', 'soft', 'breeze', 'touch', 'sheenHair', 'sheenBow', 'sheenSkirt', 'sheenBack'] as const)
export type TexturePart = typeof TEXTURE_PARTS[number]

export interface TextureSwitch {
  part: TexturePart
  on: boolean
  /** For the light: the hour of the day to show, in place of the one of now. */
  hour?: number
}

export function isTextureSwitch(value: unknown): value is TextureSwitch {
  if (typeof value !== 'object' || value === null)
    return false
  const { part, on } = value as Partial<TextureSwitch>
  return typeof on === 'boolean' && (TEXTURE_PARTS as readonly unknown[]).includes(part)
}
