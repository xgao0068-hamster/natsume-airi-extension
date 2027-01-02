/**
 * What the preview of the settings can play. It is built from the tables of the code, so a new face, action,
 * scene, or move is on the list without a line here. Only the moves to a song have no name in those tables.
 */
import type { ActionName, FaceName, GrooveMove } from '../shared/performances'
import type { Scene } from './life/scenes'

import { ACTION_MS, ACTION_NAMES, FACE_NAMES, GESTURE_NAMES, GROOVE_MOVES, isGesture } from '../shared/performances'
import { ACTIONS, FACES } from '../stage/src/performance-data'
import { SCENE_CATALOG } from './life/scenes'

/** A face has no time of its own: it stays this long. */
export const FACE_PREVIEW_MS = 4000
/** A move to a song goes round: this long of it is one play. */
export const GROOVE_PREVIEW_MS = 6000

export const GROOVE_LABELS: Readonly<Record<GrooveMove, string>> = Object.freeze({
  nod: '点头打拍',
  sway: '左右轻晃',
  tap: '踮脚打拍',
  shoulder: '左右动肩',
  seat: '坐着晃身子',
  step: '左右踏步',
})

export type PreviewItem = { id: string, label: string, ms: number } & (
  | { kind: 'face', face: FaceName }
  | { kind: 'action', action: ActionName }
  | { kind: 'scene', scene: Scene }
  | { kind: 'groove', move: GrooveMove }
)

export interface PreviewGroup {
  name: string
  items: readonly PreviewItem[]
}

const action = (name: ActionName): PreviewItem => ({ id: `action.${name}`, label: ACTIONS[name].label, ms: ACTION_MS[name], kind: 'action', action: name })

export const PREVIEW_GROUPS: readonly PreviewGroup[] = Object.freeze([
  { name: '表情', items: FACE_NAMES.map((face): PreviewItem => ({ id: `face.${face}`, label: FACES[face].label, ms: FACE_PREVIEW_MS, kind: 'face', face })) },
  { name: '手势', items: GESTURE_NAMES.map(action) },
  { name: '动作', items: ACTION_NAMES.filter(name => !isGesture(name)).map(action) },
  {
    name: '小场景',
    items: SCENE_CATALOG.map(({ key, scene }): PreviewItem => ({
      id: `scene.${key}`,
      label: scene.label,
      ms: scene.steps.reduce((sum, step) => sum + step.ms, 0),
      kind: 'scene',
      scene,
    })),
  },
  { name: '听歌的动法', items: GROOVE_MOVES.map((move): PreviewItem => ({ id: `groove.${move}`, label: GROOVE_LABELS[move], ms: GROOVE_PREVIEW_MS, kind: 'groove', move })) },
])

const ITEMS: ReadonlyMap<string, PreviewItem> = new Map(PREVIEW_GROUPS.flatMap(group => group.items).map(item => [item.id, item]))

/** `undefined`: the name is not on the list, and nothing plays. */
export function previewItem(id: string): PreviewItem | undefined {
  return ITEMS.get(id)
}
