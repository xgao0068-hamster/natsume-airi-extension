import type { PlayerProcess } from './player'

import { describe, expect, it } from 'vitest'

import { FakeClock } from '../main/test-support'
import { Player } from './player'

function world() {
  const clock = new FakeClock()
  const processes: Array<{ path: string, line: (text: string) => void, exit: (code: number | null) => void, killed: boolean }> = []
  const player = new Player((path): PlayerProcess => {
    const item = { path, line: (_: string) => {}, exit: (_: number | null) => {}, killed: false }
    processes.push(item)
    return {
      onLine: callback => (item.line = callback),
      onExit: callback => (item.exit = callback),
      kill: () => (item.killed = true),
    }
  }, clock)
  const events: string[] = []
  const play = (path = 'a.wav') => player.play(path, {
    started: ms => events.push(`started ${ms}`),
    ended: () => events.push('ended'),
    failed: () => events.push('failed'),
  })
  return { clock, player, processes, events, play }
}

describe('the player', () => {
  it('tells the start with the length of the sound, and then the end', () => {
    const w = world()
    w.play()
    w.processes[0]!.line('started 1.234 builtin')
    w.processes[0]!.exit(0)
    expect(w.events).toEqual(['started 1234', 'ended'])
  })

  it('stops the old sound for a new one', () => {
    const w = world()
    w.play()
    w.processes[0]!.line('started 3 builtin')
    w.play('b.wav')
    expect(w.processes[0]!.killed).toBe(true)
    w.processes[0]!.exit(null)
    expect(w.events).toEqual(['started 3000', 'ended'])
  })

  it('gives up a player that is not heard in time, and stays quiet for a while', () => {
    const w = world()
    w.play()
    w.clock.advance(3500)
    expect(w.processes[0]!.killed).toBe(true)
    w.play('b.wav')
    expect(w.processes).toHaveLength(1)
    expect(w.events).toEqual(['failed', 'failed'])
    w.clock.advance(30_000)
    w.play('c.wav')
    expect(w.processes).toHaveLength(2)
  })

  it('stays quiet for a while after an output that did not start, and not after a broken file', () => {
    const w = world()
    w.play()
    w.processes[0]!.exit(2)
    expect(w.player.backedOff).toBe(false)
    w.play()
    w.processes[1]!.exit(3)
    expect(w.player.backedOff).toBe(true)
  })
})
