/** The cases of `turn_spec.lua`. */
import { describe, expect, it } from 'vitest'

import { createRig } from './test-support'

function setup(turnMax = 60) {
  const rig = createRig('{}', { config: { turnMax } })
  return { rig, turn: rig.turn }
}

describe('a turn of speech', () => {
  it('passes events and reactions on, and follows the phase', () => {
    const { rig, turn } = setup()
    turn.event('listen_start', undefined, 'key')
    expect(turn.current()).toMatchObject({ phase: 'listen', source: 'key' })
    turn.event('listen_end')
    expect(turn.current().phase).toBe('think')
    turn.event('task_started')
    expect(turn.current().phase).toBe('process')
    turn.react('success', '好了。')
    expect(turn.current().phase).toBe('idle')
    expect(rig.calls).toEqual(['turn listen_start', 'turn listen_end', 'turn task_started', 'react success 好了。'])
  })

  it('is taken back after 60 seconds without news, and the log says which way it came', () => {
    const { rig, turn } = setup()
    turn.event('listen_start', undefined, 'wake')
    turn.event('listen_end')
    turn.event('task_started')
    expect(rig.time.pending).toBe(1)
    rig.time.advance(60)
    expect(rig.calls.at(-1)).toBe('turn cancel')
    expect(turn.current().phase).toBe('idle')
    expect(rig.logs.at(-1)).toMatchObject({ event: 'turn.stuck', fields: { phase: 'process', source: 'wake' } })
  })

  it('has one timer at a time, and none after the end', () => {
    const { rig, turn } = setup()
    turn.event('listen_start')
    turn.event('listen_end')
    turn.event('task_started')
    expect(rig.time.pending).toBe(1)
    turn.react('failure')
    expect(rig.time.pending).toBe(0)
  })

  it('has no limit while it listens or waits for you, and a touch does not end it', () => {
    const { rig, turn } = setup()
    turn.event('listen_start')
    expect(rig.time.pending).toBe(0)
    turn.event('listen_end')
    turn.event('confirm_needed')
    expect(rig.time.pending).toBe(0)
    turn.event('confirm_yes')
    expect(turn.current().phase).toBe('process')
    turn.react('touch')
    expect(turn.current().phase).toBe('process')
    turn.react('unclear')
    expect(turn.current().phase).toBe('idle')
  })

  it('logs a turn that a new one replaced', () => {
    const { rig, turn } = setup()
    turn.event('listen_start', undefined, 'key')
    turn.event('listen_end')
    turn.event('listen_start', undefined, 'dictation')
    expect(rig.logs.at(-1)?.event).toBe('turn.unfinished')
    expect(turn.current().source).toBe('dictation')
  })

  it('ends with a reaction that another part made', () => {
    const { rig, turn } = setup()
    turn.event('listen_start')
    turn.event('listen_end')
    turn.event('task_started')
    turn.seen('success')
    expect(turn.current().phase).toBe('idle')
    expect(rig.time.pending).toBe(0)
    turn.event('listen_start')
    turn.seen('touch')
    expect(turn.current().phase).toBe('listen')
  })

  it('has no limit with turnMax 0', () => {
    const { rig, turn } = setup(0)
    turn.event('listen_start')
    turn.event('listen_end')
    expect(rig.time.pending).toBe(0)
  })
})
