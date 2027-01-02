import { describe, expect, it } from 'vitest'

import { ACTION_NAMES, FACE_NAMES, GROOVE_MOVES, TRIGGER_NAMES } from '../shared/performances'
import * as scenes from './life/scenes'
import { PREVIEW_GROUPS, previewItem } from './preview-catalog'

const items = PREVIEW_GROUPS.flatMap(group => group.items)

describe('the list of the preview (PRO-1633)', () => {
  it('has every face, action, and move to a song of the tables, each once', () => {
    const ids = items.map(item => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.filter(id => id.startsWith('face.')).sort()).toEqual(FACE_NAMES.map(name => `face.${name}`).sort())
    expect(ids.filter(id => id.startsWith('action.')).sort()).toEqual(ACTION_NAMES.map(name => `action.${name}`).sort())
    expect(ids.filter(id => id.startsWith('groove.'))).toEqual(GROOVE_MOVES.map(name => `groove.${name}`))
  })

  it('has every scene that the file of the scenes declares', () => {
    const declared = Object.entries(scenes).flatMap(([name, value]) => {
      if (name === 'SCENE_CATALOG')
        return []
      if (name === 'sulkScene' || name === 'skyScene')
        return [(value as (side: 1, ms: number) => scenes.Scene)(1, 16_000)]
      const list = Array.isArray(value) ? value : [value]
      return list.filter((entry): entry is scenes.Scene => typeof entry === 'object' && entry !== null && 'steps' in entry)
    })
    const listed = items.flatMap(item => item.kind === 'scene' ? [item.scene] : [])
    for (const scene of declared)
      expect(listed.map(entry => entry.label), scene.name).toContain(scene.label)
    expect(listed).toHaveLength(declared.length)
  })

  it('gives each one a Chinese name and a time', () => {
    for (const item of items) {
      expect(item.label, item.id).toMatch(/\p{Script=Han}/u)
      expect(item.ms, item.id).toBeGreaterThan(0)
    }
  })

  it('knows no other name: no trigger, and no act of the control socket', () => {
    for (const name of [...TRIGGER_NAMES, 'face.nothing', 'action.fly', 'music.start', 'osu.pass', '__proto__', ''])
      expect(previewItem(name), name).toBeUndefined()
  })
})
