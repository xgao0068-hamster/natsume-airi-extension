import { describe, expect, it } from 'vitest'

import { controlChannel, stageInboundChannel } from './messages'
import { ACCOMPANY_ACTS, ACT_NAMES, ACTION_NAMES, FACE_NAMES, resolveFaceName, TRIGGER_NAMES } from './performances'

describe('the names of faces and actions', () => {
  it('lists every trigger, face, and action once', () => {
    expect(new Set(ACT_NAMES).size).toBe(ACT_NAMES.length)
    expect(ACT_NAMES).toHaveLength(TRIGGER_NAMES.length + FACE_NAMES.length + ACTION_NAMES.length + ACCOMPANY_ACTS.length)
    expect(ACT_NAMES).toContain('face.smug')
    expect(ACT_NAMES).toContain('action.nod')
  })

  it('reads each face by its own name, however it is written', () => {
    // Some names have capital letters. A name that is read as no face is a face that never shows.
    for (const name of FACE_NAMES) {
      for (const written of [name, name.toLowerCase(), name.toUpperCase(), ` ${name} `])
        expect(resolveFaceName(written), written).toBe(name)
    }
  })

  it('reads the names of a `react` command, with the old ones', () => {
    expect(resolveFaceName('smile')).toBe('smile')
    expect(resolveFaceName('happy')).toBe('smile')
    expect(resolveFaceName('blush')).toBe('shy')
    for (const name of ['neutral', 'default', 'none', 'normal', 'reset', ''])
      expect(resolveFaceName(name), name).toBe('neutral')
    expect(resolveFaceName('wave')).toBeUndefined()
  })
})

describe('the messages of faces and actions', () => {
  it('takes them in range, and refuses the rest', () => {
    for (const message of [
      { v: 1, type: 'expression.set', name: 'angry', intensity: 0.6, holdMs: 1200, idle: true },
      { v: 1, type: 'action.play', name: 'nod' },
      { v: 1, type: 'perform.stop' },
      { v: 1, type: 'gaze.set', x: -1, y: 1, durationMs: 1500 },
    ])
      expect(stageInboundChannel.parse(message).ok, JSON.stringify(message)).toBe(true)
    for (const message of [
      { v: 1, type: 'expression.set', name: 'angry', intensity: 2 },
      { v: 1, type: 'action.play', name: 'fly' },
      { v: 1, type: 'gaze.set', x: 2, y: 0, durationMs: 1500 },
    ])
      expect(stageInboundChannel.parse(message).ok, JSON.stringify(message)).toBe(false)
    expect(controlChannel.parse({ v: 1, type: 'act', name: 'tapHead' }).ok).toBe(true)
    expect(controlChannel.parse({ v: 1, type: 'act', name: 'jump' }).ok).toBe(false)
  })
})
